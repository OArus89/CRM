package ru.motoservice.crm.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import ru.motoservice.crm.R
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.server.ServerApi

/** What signing in and out shows on the home screen: a request under way, and what the last one ended with. */
data class SessionState(
    val working: Boolean = false,
    val notice: Notice? = null,
)

/**
 * Signing in and out from the home screen (AUTH-001), a part of the view model with a state of its
 * own, as [ru.motoservice.crm.update.AppUpdates] is. A refusal or a lost connection says what
 * happened; the form keeps what was typed, and shows success only once the server signed the user in.
 * While the Keystore fails to open the phone's secrets, it reads them again, and hands the server to
 * [onSecretsRead] once they open (#69).
 */
class SessionControls(
    private val scope: CoroutineScope,
    private val account: Account,
    private val connection: () -> ServerApi?,
    private val onSecretsRead: (PairedServer) -> Unit,
) {
    private val mutableState = MutableStateFlow(SessionState())
    val state: StateFlow<SessionState> = mutableState.asStateFlow()
    private var job: Job? = null

    fun signIn(
        login: String,
        password: String,
    ) {
        val connection = connection() ?: return
        if (job?.isActive == true) return
        if (login.isBlank() || password.isEmpty()) {
            mutableState.value = SessionState(notice = Notice.Text(R.string.sign_in_empty))
            return
        }
        mutableState.value = SessionState(working = true)
        // The login as typed, as the web sends it: the server decides what matches.
        job = scope.launch { mutableState.value = SessionState(notice = signInNotice(account.signIn(connection, login, password))) }
    }

    fun signOut() {
        val connection = connection() ?: return
        if (job?.isActive == true) return
        mutableState.value = SessionState(working = true)
        job =
            scope.launch {
                val answered = account.signOut(connection)
                mutableState.value = SessionState(notice = if (answered) null else Notice.Text(R.string.sign_out_offline))
            }
    }

    /**
     * Reads the phone's secrets again while the Keystore fails to open them
     * ([AccountState.SecretsUnavailable]), when the person asks to: it works meanwhile, and says so
     * if they still don't open. Done [quietly], whenever the app comes back to the front, it shows
     * neither; what it said last goes once they open.
     */
    fun readSecretsAgain(quietly: Boolean = false) {
        if (account.state.value != AccountState.SecretsUnavailable || job?.isActive == true) return
        if (!quietly) mutableState.value = SessionState(working = true)
        job =
            scope.launch {
                val server = account.load(again = true)
                val unread = account.state.value == AccountState.SecretsUnavailable
                if (!quietly || !unread) {
                    mutableState.value = SessionState(notice = Notice.Text(R.string.account_secrets_not_read).takeIf { unread })
                }
                server?.let(onSecretsRead)
            }
    }

    /** Forgets what the last request ended with, as once the phone is unpaired. */
    fun reset() {
        job?.cancel()
        mutableState.value = SessionState()
    }
}
