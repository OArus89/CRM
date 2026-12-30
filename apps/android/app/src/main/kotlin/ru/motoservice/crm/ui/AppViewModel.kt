package ru.motoservice.crm.ui

import android.app.Application
import androidx.annotation.StringRes
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ru.motoservice.crm.BuildConfig
import ru.motoservice.crm.R
import ru.motoservice.crm.api.ApiException
import ru.motoservice.crm.api.generated.Meta
import ru.motoservice.crm.api.generated.ScanResolution
import ru.motoservice.crm.api.generated.ScanResolveRequestInput
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.pairing.PairedServerStore
import ru.motoservice.crm.pairing.PairingCode
import ru.motoservice.crm.scan.ScannedCode
import ru.motoservice.crm.server.PairingResult
import ru.motoservice.crm.server.ServerConnection
import ru.motoservice.crm.server.isCertificateRefusal
import ru.motoservice.crm.server.pair
import ru.motoservice.crm.update.AppUpdates
import ru.motoservice.crm.update.UpdateCheck
import ru.motoservice.crm.update.updateCheck
import java.io.IOException

sealed interface Screen {
    data object Home : Screen

    data object PairingScanner : Screen

    data object Pairing : Screen

    data object CodeScanner : Screen

    data class ScanResult(
        val code: ScannedCode,
        val outcome: ScanOutcome,
    ) : Screen
}

sealed interface ServerStatus {
    data object Checking : ServerStatus

    data class Online(
        val meta: Meta,
    ) : ServerStatus

    data object Offline : ServerStatus

    data object WrongCertificate : ServerStatus
}

sealed interface ScanOutcome {
    data object Resolving : ScanOutcome

    data class Resolved(
        val resolution: ScanResolution,
    ) : ScanOutcome

    /**
     * The server doesn't know this phone: pinning the CA is not pairing it, which needs a pairing
     * code from the owner (#32).
     */
    data object PairingRequired : ScanOutcome

    /** The server needs a signed-in user, which comes with the app's sign-in screen. */
    data object SignInRequired : ScanOutcome

    data object Unreachable : ScanOutcome

    data class Failed(
        val code: String,
    ) : ScanOutcome
}

data class UiState(
    /** Whether the stored pairing has been read: until then Home can't tell a paired phone from a new one. */
    val loaded: Boolean = false,
    val screen: Screen = Screen.Home,
    val server: PairedServer? = null,
    val status: ServerStatus = ServerStatus.Checking,
    /** A message for the home screen, such as why pairing failed. */
    @StringRes val notice: Int? = null,
) {
    /** What the server says about this app: a newer one, or one it requires. */
    val updateCheck: UpdateCheck
        get() = (status as? ServerStatus.Online)?.let { updateCheck(it.meta, BuildConfig.VERSION_CODE.toLong()) } ?: UpdateCheck.NONE
}

/**
 * The app's one screen state (architecture §13: MVVM). Pairing and scanning results show only once
 * the server has answered; a network error never looks like a success.
 */
class AppViewModel(
    application: Application,
) : AndroidViewModel(application) {
    private val store = PairedServerStore(application)
    private var connection: ServerConnection? = null
    private var pairing: Job? = null
    private val mutableState = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = mutableState.asStateFlow()

    /** Updating the app from the paired server. */
    val updates =
        AppUpdates(
            application,
            viewModelScope,
            connection = { connection },
            offer = { mutableState.value.updateCheck.offer },
            onServerChanged = { refreshStatus(quietly = true) },
        )

    init {
        viewModelScope.launch {
            val server = withContext(Dispatchers.IO) { store.load() }
            if (server != null) connect(server, status = ServerStatus.Checking)
            mutableState.update { it.copy(loaded = true) }
        }
    }

    fun startPairing() = mutableState.update { it.copy(screen = Screen.PairingScanner, notice = null) }

    fun scanCode() = mutableState.update { it.copy(screen = Screen.CodeScanner, notice = null) }

    /** Back to Home. Leaving the pairing screen gives the pairing up: the person never saw it succeed. */
    fun goHome() {
        pairing?.cancel()
        mutableState.update { it.copy(screen = Screen.Home) }
    }

    fun onPairingCode(code: ScannedCode) {
        when (val parsed = PairingCode.parse(code.text)) {
            PairingCode.NotPairing -> showHome(R.string.pairing_not_a_code)
            is PairingCode.NewerFormat -> showHome(R.string.pairing_newer_format)
            is PairingCode.Valid -> {
                mutableState.update { it.copy(screen = Screen.Pairing) }
                pairing?.cancel()
                pairing =
                    viewModelScope.launch {
                        val result = pair(parsed.link)
                        // Unless the person left the pairing screen meanwhile.
                        if (mutableState.value.screen == Screen.Pairing) finishPairing(result)
                    }
            }
        }
    }

    private suspend fun finishPairing(result: PairingResult) {
        when (result) {
            is PairingResult.Paired -> {
                withContext(Dispatchers.IO) { store.save(result.server) }
                connect(result.server, ServerStatus.Online(result.meta))
                showHome(R.string.pairing_done)
            }

            PairingResult.WrongCertificate -> {
                showHome(R.string.pairing_wrong_certificate)
            }

            PairingResult.Unreachable -> {
                showHome(R.string.pairing_unreachable)
            }

            is PairingResult.ServerError -> {
                showHome(R.string.pairing_server_error)
            }
        }
    }

    fun onCode(code: ScannedCode) {
        val connection = connection ?: return goHome()
        mutableState.update { it.copy(screen = Screen.ScanResult(code, ScanOutcome.Resolving)) }
        viewModelScope.launch {
            val outcome =
                try {
                    ScanOutcome.Resolved(connection.call { it.resolveScan(ScanResolveRequestInput(code.text)) })
                } catch (error: ApiException) {
                    when (error.code) {
                        ApiException.DEVICE_NOT_PAIRED -> ScanOutcome.PairingRequired
                        ApiException.UNAUTHENTICATED -> ScanOutcome.SignInRequired
                        else -> ScanOutcome.Failed(error.code)
                    }
                } catch (ignored: IOException) {
                    ScanOutcome.Unreachable
                }
            // Only if the person still waits for this code.
            mutableState.update { state ->
                val screen = state.screen
                if (screen is Screen.ScanResult && screen.code == code) state.copy(screen = screen.copy(outcome = outcome)) else state
            }
        }
    }

    /**
     * Asks the server for its meta again. Done [quietly], when the app comes back to the front, the
     * last status shows until the answer comes, and a check already under way is left to finish.
     */
    fun refreshStatus(quietly: Boolean = false) {
        val connection = connection ?: return
        if (quietly && mutableState.value.status == ServerStatus.Checking) return
        if (!quietly) mutableState.update { it.copy(status = ServerStatus.Checking) }
        viewModelScope.launch {
            val status =
                try {
                    ServerStatus.Online(connection.call { it.getMeta() })
                } catch (error: IOException) {
                    if (isCertificateRefusal(error)) ServerStatus.WrongCertificate else ServerStatus.Offline
                } catch (ignored: ApiException) {
                    ServerStatus.Offline
                }
            // Unless the phone was unpaired meanwhile.
            if (this@AppViewModel.connection === connection) {
                mutableState.update { it.copy(status = status, server = connection.server) }
            }
        }
    }

    fun forgetServer() {
        connection = null
        updates.cancel()
        mutableState.update { it.copy(server = null, status = ServerStatus.Checking, notice = null) }
        viewModelScope.launch(Dispatchers.IO) { store.clear() }
    }

    private fun connect(
        server: PairedServer,
        status: ServerStatus,
    ) {
        connection = ServerConnection(server)
        mutableState.update { it.copy(server = server, status = status) }
        if (status == ServerStatus.Checking) refreshStatus()
    }

    private fun showHome(
        @StringRes notice: Int,
    ) = mutableState.update { it.copy(screen = Screen.Home, notice = notice) }
}
