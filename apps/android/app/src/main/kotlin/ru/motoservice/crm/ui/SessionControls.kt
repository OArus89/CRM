package ru.motoservice.crm.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import ru.motoservice.crm.R
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.AccountOutcome
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.server.ServerApi
import ru.motoservice.crm.uploads.UploadSessions
import java.io.IOException

/**
 * What signing in and out shows on the home screen: a request under way, what the last one ended
 * with, and the question signing out asks first while the user's unsent records wait.
 */
data class SessionState(
    val working: Boolean = false,
    val notice: Notice? = null,
    val confirm: SignOutConfirm? = null,
)

/** What signing out asks about the user's [count] unsent records (docs/modules/work-orders.md, App). */
sealed interface SignOutConfirm {
    val count: Int

    /** Keep them until the user's next sign-in on the phone, or delete them? */
    data class Keep(
        override val count: Int,
    ) : SignOutConfirm

    /** Delete them for good? */
    data class Delete(
        override val count: Int,
    ) : SignOutConfirm
}

/**
 * Signing in and out from the home screen (AUTH-001), a part of the view model with a state of its
 * own, as [ru.motoservice.crm.update.AppUpdates] is. A refusal or a lost connection says what
 * happened; the form keeps what was typed, and shows success only once the server signed the user in.
 * The user's unsent records go once they sign in, and signing out asks what becomes of them ([uploads]).
 * While the Keystore fails to open the phone's secrets, it reads them again, and hands the server to
 * [onSecretsRead] once they open (#69).
 */
class SessionControls(
    private val scope: CoroutineScope,
    private val account: Account,
    private val connection: () -> ServerApi?,
    private val uploads: UploadSessions,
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
        job =
            scope.launch {
                val outcome = account.signIn(connection, login, password)
                val user = signedInUser
                // Their records go now; the phone says once that it deleted those that waited too long.
                val expired = outcome == AccountOutcome.Done && user != null && uploads.signedIn(user)
                mutableState.value = SessionState(notice = if (expired) Notice.Text(R.string.uploads_expired) else signInNotice(outcome))
            }
    }

    /** Signs the user out; while records of theirs wait on the phone, it asks first what becomes of them. */
    fun signOut() {
        if (connection() == null || job?.isActive == true) return
        val count = signedInUser?.let(uploads::countOf) ?: 0
        if (count > 0) mutableState.value = SessionState(confirm = SignOutConfirm.Keep(count)) else endSession()
    }

    /** Signs out, and keeps the user's records for their next sign-in on the phone. */
    fun keepAndSignOut() = endSession()

    /** Asks once more before the user's records are deleted. */
    fun deleteAndSignOut() {
        val asked = mutableState.value.confirm ?: return
        mutableState.value = SessionState(confirm = SignOutConfirm.Delete(asked.count))
    }

    /**
     * Deletes the user's records, then signs out. When the phone can't delete them, the user stays
     * signed in, with their records, and is told.
     */
    fun confirmDelete() {
        val user = signedInUser
        if (user == null || job?.isActive == true) return cancelSignOut()
        mutableState.value = SessionState(working = true)
        job =
            scope.launch {
                val deleted =
                    try {
                        uploads.discard(user)
                        true
                    } catch (ignored: IOException) {
                        false
                    }
                if (deleted) signOutNow() else mutableState.value = SessionState(notice = Notice.Text(R.string.uploads_not_changed))
            }
    }

    /** Stays signed in, as the user cancelled. */
    fun cancelSignOut() {
        if (job?.isActive != true) mutableState.value = SessionState()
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

    private fun endSession() {
        if (connection() == null || job?.isActive == true) return
        mutableState.value = SessionState(working = true)
        job = scope.launch { signOutNow() }
    }

    private suspend fun signOutNow() {
        // Without a connection the phone is unpaired, and no one is signed in.
        val connection = connection()
        val answered = connection == null || account.signOut(connection)
        mutableState.value = SessionState(notice = if (answered) null else Notice.Text(R.string.sign_out_offline))
    }

    /** The user signed in, as the phone keeps it with their session: after a restart, before the server says who, too. */
    private val signedInUser: String? get() = (account.state.value as? AccountState.SignedIn)?.userId
}
