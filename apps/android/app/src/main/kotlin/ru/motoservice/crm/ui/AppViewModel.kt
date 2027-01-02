package ru.motoservice.crm.ui

import android.app.Application
import android.content.Context
import android.os.Build
import android.provider.Settings
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import ru.motoservice.crm.BuildConfig
import ru.motoservice.crm.R
import ru.motoservice.crm.account.AccountOutcome
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.account.VEHICLES_READ
import ru.motoservice.crm.api.ApiException
import ru.motoservice.crm.api.generated.Meta
import ru.motoservice.crm.api.generated.ScanResolution
import ru.motoservice.crm.api.generated.ScanResolveRequestInput
import ru.motoservice.crm.appGraph
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.pairing.PairingCode
import ru.motoservice.crm.scan.ScannedCode
import ru.motoservice.crm.scan.vehicleToOpen
import ru.motoservice.crm.server.PairingResult
import ru.motoservice.crm.server.ServerConnection
import ru.motoservice.crm.server.isCertificateRefusal
import ru.motoservice.crm.server.pair
import ru.motoservice.crm.update.AppUpdates
import ru.motoservice.crm.update.UpdateCheck
import ru.motoservice.crm.update.updateCheck
import ru.motoservice.crm.vehicles.VehicleCardState
import ru.motoservice.crm.vehicles.seenWith
import java.io.File
import java.io.IOException
import java.util.concurrent.atomic.AtomicLong

sealed interface Screen {
    /** A screen that opens with nothing passed to it: [AppViewModel.open] opens it. */
    sealed interface Plain : Screen

    data object Home : Screen

    data object PairingScanner : Plain

    /** The phone is making first contact with the server a pairing QR code names. */
    data object Pairing : Screen

    /**
     * The phone reached [server] and trusts it; its person names the phone before it pairs with
     * [code]. While [working], it is pairing; [notice] says why the last try failed, when the code
     * still holds and the person can try again with what they typed.
     */
    data class DeviceName(
        val server: PairedServer,
        val meta: Meta,
        val code: String,
        val suggested: String,
        val working: Boolean = false,
        val notice: Notice? = null,
    ) : Screen

    data object CodeScanner : Plain

    /** The app's version and the licences of its libraries (#44). */
    data object About : Plain

    /** The unsent records of the user signed in: the upload queue's items (architecture §13). */
    data object Uploads : Plain

    /**
     * What the scanned [code] resolved to. [request]: the token of the request the screen waits for,
     * or answered; an answer to any other request is late, and changes nothing.
     */
    data class ScanResult(
        val code: ScannedCode,
        val outcome: ScanOutcome,
        val request: Long = 0,
    ) : Screen {
        /**
         * What shows once the server resolved the code to [outcome]: a vehicle, when it is the only
         * match, opens at once, its card waiting for the load [load]; otherwise the matches show, to
         * choose from (docs/modules/vehicles.md, App).
         */
        fun resolved(
            outcome: ScanOutcome,
            load: Long,
        ): Screen {
            val vehicle = (outcome as? ScanOutcome.Resolved)?.resolution?.let(::vehicleToOpen)
            return if (vehicle == null) copy(outcome = outcome) else VehicleCard(vehicle.id, load = load)
        }
    }

    /**
     * The card of the vehicle [vehicleId], read-only, as a scan opened it. [matches]: the scan's
     * matches the person chose it among, which Back returns to. [load]: the token of the load the
     * card waits for, or shows; an answer to any other load is late, and changes nothing.
     */
    data class VehicleCard(
        val vehicleId: String,
        val card: VehicleCardState = VehicleCardState.Loading,
        val matches: ScanResult? = null,
        val load: Long = 0,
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

    /** The user signed in may not look codes up (scan.resolve). */
    data object Forbidden : ScanOutcome

    data object Unreachable : ScanOutcome

    data class Failed(
        val code: String,
    ) : ScanOutcome
}

data class UiState(
    /** Whether the stored pairing has been read: until then Home can't tell a paired phone from a new one. */
    val loaded: Boolean = false,
    val screen: Screen = Screen.Home,
    val account: AccountState = AccountState.Unpaired(),
    val server: PairedServer? = null,
    val status: ServerStatus = ServerStatus.Checking,
    /** A message for the home screen, such as why pairing failed. */
    val notice: Notice? = null,
) {
    /** What the user signed in may do, once the server has said: the codes of packages/domain/src/permissions.ts. */
    val permissions: Set<String>? get() = (account as? AccountState.SignedIn)?.permissions

    /** What the server says about this app: a newer one, or one it requires. */
    val updateCheck: UpdateCheck
        get() = (status as? ServerStatus.Online)?.let { updateCheck(it.meta, BuildConfig.VERSION_CODE.toLong()) } ?: UpdateCheck.NONE
}

/**
 * The state once the phone's account is [account]. When the owner revoked the phone or the server
 * ended the session, Home shows and says so, whatever was open; scanning, which needs someone
 * signed in, ends with any session, and so does what a scan opened, such as a vehicle's card with
 * its client, and the list of the user's unsent records. A vehicle's card shows only what the user
 * may still see. An unpaired phone shows no server, and a signed-in one no longer needs what Home
 * said before.
 */
fun UiState.withAccount(account: AccountState): UiState {
    val next =
        when (account) {
            is AccountState.Unpaired -> copy(account = account, server = null, status = ServerStatus.Checking)
            is AccountState.SignedIn -> copy(account = account, notice = null)
            is AccountState.SignedOut, AccountState.SecretsUnavailable -> copy(account = account)
        }
    val notice = accountNotice(account)
    val needsUser =
        next.screen is Screen.CodeScanner ||
            next.screen is Screen.ScanResult ||
            next.screen is Screen.VehicleCard ||
            next.screen is Screen.Uploads
    return when {
        notice != null -> next.copy(screen = Screen.Home, notice = notice)
        needsUser && account !is AccountState.SignedIn -> next.copy(screen = Screen.Home)
        else -> next.copy(screen = next.screen.seenWith(next.permissions))
    }
}

/** Back to Home, which says [notice]. */
private fun MutableStateFlow<UiState>.showHome(notice: Notice?) = update { it.copy(screen = Screen.Home, notice = notice) }

/**
 * This screen as a user with [permissions] may see it, once the server has said: a vehicle's card
 * goes Home without vehicles.read, and shows no client without clients.read.
 */
private fun Screen.seenWith(permissions: Set<String>?): Screen =
    when {
        this !is Screen.VehicleCard || permissions == null -> this
        VEHICLES_READ !in permissions -> Screen.Home
        else -> copy(card = card.seenWith(permissions))
    }

/** Where Back leads from this screen: from a vehicle's card, to the matches it was chosen among, if it was; otherwise Home. */
val Screen.backTo: Screen get() = (this as? Screen.VehicleCard)?.matches ?: Screen.Home

/**
 * The app's one screen state (architecture §13: MVVM). Pairing, signing in and scanning results show
 * only once the server has answered; a network error never looks like a success.
 */
class AppViewModel(
    application: Application,
) : AndroidViewModel(application) {
    private val graph = appGraph(application)
    private val account = graph.account
    private var connection: ServerConnection? = null
    private var pairing: Job? = null
    private val scans = AtomicLong()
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

    /**
     * Signing in and out, and reading the phone's secrets again; once they open, the phone connects as
     * after a start.
     */
    val session =
        SessionControls(
            viewModelScope,
            account,
            connection = { connection },
            uploads = graph.sessions,
            onSecretsRead = { connect(it, ServerStatus.Checking) },
        )

    /** The unsent records of the upload queue. */
    val uploads = UploadControls(viewModelScope, graph.uploads, account)

    /** The cards of scanned vehicles. */
    val vehicles = VehicleCards(viewModelScope, account, connection = { connection }, mutableState)

    init {
        viewModelScope.launch {
            val server = graph.loadAccount()
            // Only from the state just read on: the account outlives this screen state (AppGraph), and
            // what it said before, such as that the owner revoked the phone, was another screen's to say.
            launch(start = CoroutineStart.UNDISPATCHED) {
                account.state.collect { account ->
                    if (account is AccountState.Unpaired) {
                        connection = null
                        updates.cancel()
                        session.reset()
                    }
                    mutableState.update { it.withAccount(account) }
                }
            }
            if (server != null) connect(server, ServerStatus.Checking)
            mutableState.update { it.copy(loaded = true) }
        }
    }

    /**
     * Home showed [notice]: when it is what the account had yet to say, such as a revocation a worker
     * found while no screen was open, it is said, and the next screen doesn't say it again.
     */
    fun noticeShown(notice: Notice) {
        if (notice == accountNotice(account.state.value)) viewModelScope.launch { account.noticeShown() }
    }

    /** Opens a scanner, About, or the unsent records. What Home last said goes, since the person has moved on. */
    fun open(screen: Screen.Plain) = mutableState.update { it.copy(screen = screen, notice = null) }

    /**
     * Back to Home. Leaving while the phone talks to the server gives pairing up. Once the phone has
     * the server's answer, it keeps the pairing all the same; cut off before, a credential the server
     * issued is lost with the code, and the owner's list shows a phone that never connected.
     */
    fun goHome() {
        pairing?.cancel()
        mutableState.update { it.copy(screen = Screen.Home) }
    }

    /** Back, where [Screen.backTo] leads. */
    fun back() {
        val previous = mutableState.value.screen.backTo
        if (previous == Screen.Home) goHome() else mutableState.update { it.copy(screen = previous) }
    }

    /** A QR code read on the pairing scanner: the phone checks the server it names, then asks for a name. */
    fun onPairingCode(code: ScannedCode) {
        val parsed = PairingCode.parse(code.text)
        val link = (parsed as? PairingCode.Valid)?.link
        val pairingCode = link?.code
        if (link == null || pairingCode == null) {
            val notice =
                when {
                    parsed is PairingCode.NewerFormat -> R.string.pairing_newer_format
                    // A QR code without a code, as the bootstrap page had before #32, names the server: only the owner gives one.
                    link != null -> R.string.pairing_needs_code
                    else -> R.string.pairing_not_a_code
                }
            mutableState.showHome(Notice.Text(notice))
            return
        }
        mutableState.update { it.copy(screen = Screen.Pairing) }
        pairing?.cancel()
        pairing =
            viewModelScope.launch {
                val result = pair(link)
                // Unless the person left the pairing screen meanwhile.
                if (mutableState.value.screen != Screen.Pairing) return@launch
                if (result is PairingResult.Paired) {
                    val name = suggestedDeviceName(getApplication())
                    mutableState.update { it.copy(screen = Screen.DeviceName(result.server, result.meta, pairingCode, name)) }
                } else {
                    mutableState.showHome(contactNotice(result))
                }
            }
    }

    /**
     * The name the person gave the phone on [Screen.DeviceName]: the phone pairs with the owner's
     * code. Home shows once it has, or once only a new code can help; otherwise the screen stays, with
     * what was typed, and says what happened.
     */
    fun onDeviceName(name: String) {
        val naming = mutableState.value.screen as? Screen.DeviceName ?: return
        if (name.isBlank() || naming.working) return
        val working = naming.copy(working = true, notice = null)
        mutableState.update { it.copy(screen = working) }
        pairing?.cancel()
        pairing =
            viewModelScope.launch {
                val outcome = account.pair(ServerConnection(naming.server), naming.server, naming.code, name.trim())
                if (outcome == AccountOutcome.Done) connect(naming.server, ServerStatus.Online(naming.meta))
                if (outcome == AccountOutcome.Done || pairingNeedsNewCode(outcome)) {
                    mutableState.showHome(pairingNotice(outcome))
                } else {
                    // Unless the person left the screen meanwhile.
                    mutableState.update { if (it.screen == working) it.copy(screen = naming.copy(notice = pairingNotice(outcome))) else it }
                }
            }
    }

    fun onCode(code: ScannedCode) {
        val connection = connection ?: return goHome()
        val resolving = Screen.ScanResult(code, ScanOutcome.Resolving, request = scans.incrementAndGet())
        mutableState.update { it.copy(screen = resolving) }
        viewModelScope.launch {
            val outcome =
                try {
                    ScanOutcome.Resolved(account.call(connection) { it.resolveScan(ScanResolveRequestInput(code.text)) })
                } catch (error: ApiException) {
                    // A revoked phone or an ended session takes the person Home, which says why.
                    if (error.code == ApiException.FORBIDDEN) ScanOutcome.Forbidden else ScanOutcome.Failed(error.code)
                } catch (ignored: IOException) {
                    ScanOutcome.Unreachable
                }
            vehicles.showResolved(resolving, outcome)
        }
    }

    /**
     * Asks the server for its meta again, then who this phone and its user are, so that a revoked
     * phone or an ended session shows at once. Done [quietly], when the app comes back to the front,
     * the last status shows until the answer comes, and a check already under way is left to finish.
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
            if (this@AppViewModel.connection !== connection) return@launch
            mutableState.update { it.copy(status = status, server = connection.server) }
            if (status is ServerStatus.Online) account.checkSession(connection)
        }
    }

    /** Disconnects the phone from its server, as its person asked: it forgets the server and all it had from it. */
    fun forgetServer() {
        val connection = connection
        mutableState.update { it.copy(notice = null) }
        viewModelScope.launch { account.forget(connection) }
    }

    private fun connect(
        server: PairedServer,
        status: ServerStatus,
    ) {
        connection = ServerConnection(server)
        mutableState.update { it.copy(server = server, status = status) }
        if (status == ServerStatus.Checking) refreshStatus()
    }
}

/** The phone's name as its settings give it, such as «Galaxy A52», or else its model; at most what the server takes. */
private fun suggestedDeviceName(context: Context): String {
    val name = Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME)?.trim()
    return (if (name.isNullOrEmpty()) Build.MODEL.trim() else name).take(DEVICE_NAME_MAX_LENGTH)
}

/**
 * Deletes what [cacheDir] holds, but for the entries named in [keep], such as an update being
 * downloaded: nothing cached there outlasts a session or a pairing (CLAUDE.md, Android app).
 */
internal fun wipeCache(
    cacheDir: File,
    keep: Set<String>,
) {
    cacheDir.listFiles()?.filter { it.name !in keep }?.forEach { it.deleteRecursively() }
}

/** The longest device name the server takes: DEVICE_NAME_MAX_LENGTH in packages/domain. */
const val DEVICE_NAME_MAX_LENGTH = 64
