package ru.motoservice.crm.account

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import ru.motoservice.crm.api.ApiException
import ru.motoservice.crm.api.generated.MotoServiceApi
import ru.motoservice.crm.api.generated.PairRequestInput
import ru.motoservice.crm.api.generated.SignInRequestInput
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.pairing.ServerStore
import ru.motoservice.crm.server.ServerApi
import java.io.IOException
import java.security.GeneralSecurityException

/** Who this phone is to the server it is paired with. */
sealed interface AccountState {
    /**
     * Not paired. [revoked]: because the owner revoked the phone, which the phone then says.
     * [droppedUploads]: the unsent records of the upload queue that went with the pairing, when the
     * owner revoked it, or the phone found it unreadable or incomplete as it read it, which the phone
     * says too. What it says is kept until a screen has shown it ([AccountNotice]).
     */
    data class Unpaired(
        val revoked: Boolean = false,
        val droppedUploads: Int = 0,
    ) : AccountState

    /**
     * Paired, and no one is signed in. [sessionEnded]: because the server ended the session, which is
     * kept until a screen has shown it ([AccountNotice]).
     */
    data class SignedOut(
        val sessionEnded: Boolean = false,
    ) : AccountState

    /** Paired and signed in. [user] is null after a restart, until the server says who it is. */
    data class SignedIn(
        val user: SignedInUser?,
        /**
         * The id of the user signed in, as the phone keeps it with their session token: after a
         * restart, before the server has said who it is, too; null for a session kept before the
         * phone kept it. What the phone shows and counts of the upload queue goes by it; what it
         * sends waits for the server ([user]).
         */
        val userId: String? = user?.id,
    ) : AccountState {
        /** What the user may do, once the server has said: the codes of packages/domain/src/permissions.ts. */
        val permissions: Set<String>? get() = user?.permissions

        /**
         * Whether the user may look scanned codes up, once the server has said: the server refuses
         * anyone else all the same (scan.resolve, packages/domain/src/permissions.ts).
         */
        val mayScan: Boolean get() = permissions?.contains(SCAN_RESOLVE) == true
    }

    /**
     * Paired, but the Keystore failed to open the credential or the session token, as it does now
     * and then for a moment on some phones. The phone keeps everything as it was, the local cache
     * too, for [Account.load] to read again; disconnecting forgets it all, the key too (#69).
     */
    data object SecretsUnavailable : AccountState
}

/** The user signed in on this phone, as the server described them. */
data class SignedInUser(
    val id: String,
    val displayName: String,
    val permissions: Set<String>,
)

/** How pairing or signing in ended. */
sealed interface AccountOutcome {
    data object Done : AccountOutcome

    /** The server refused with the API error [code], and said to wait [retryAfterSeconds] if it did. */
    data class Refused(
        val code: String,
        val retryAfterSeconds: Long? = null,
    ) : AccountOutcome

    /** No host answered, so nothing changed. */
    data object Unreachable : AccountOutcome

    /** The server agreed, but the phone couldn't keep what it sent, so it must try again. */
    data object NotKept : AccountOutcome
}

/**
 * This phone's account with its workshop server: its pairing and the user signed in on it
 * (architecture §7.4, §13). It keeps the device credential and the session token in [secrets], sends
 * them with each request [call] makes, and forgets what the server's answer says to:
 * - DEVICE_NOT_PAIRED, once the owner revoked the phone: the credential, the session token, the
 *   paired server and the local cache (CLAUDE.md, Android app);
 * - UNAUTHENTICATED, once the session ended: the session token and the local cache.
 *
 * Every user's upload queue goes with the pairing, through [dropUploads], which returns how many items
 * it held; it outlives a session ([ru.motoservice.crm.uploads.UploadQueue]). What a request learns
 * too late, after the phone paired or signed in anew, changes nothing. What the state has yet to say
 * is kept in [notices] until a screen has shown it, as the state is lost with the process.
 */
@Suppress("TooManyFunctions") // One lock guards the credential, the token and what an answer ends: each function takes it.
class Account(
    private val servers: ServerStore,
    private val secrets: DeviceSecrets,
    private val wipeCache: () -> Unit,
    private val dropUploads: () -> Int,
    private val notices: NoticeStore,
    private val io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val mutableState = MutableStateFlow<AccountState>(AccountState.Unpaired())
    val state: StateFlow<AccountState> = mutableState.asStateFlow()

    // In memory as well, so that a request needn't open them.
    @Volatile
    private var credential: String? = null

    @Volatile
    private var token: String? = null

    // The session token the server said must change its password first: in memory only, since the
    // server says so again after a restart.
    @Volatile
    private var passwordChangeFor: String? = null

    private val changes = Mutex()

    /**
     * Reads what the phone keeps, and returns the paired server, if it is paired: that takes both the
     * server and its credential. A server pinned before devices (R0), or a credential that will never
     * open, is forgotten, and the phone pairs anew. When the Keystore fails to open the credential or
     * the session token for now, the phone keeps everything and returns the server all the same:
     * [AccountState.SecretsUnavailable].
     *
     * Read [again], it reads only in that state, and returns the server only once they open: null
     * while the Keystore still fails, and in any other state.
     *
     * The state says again what it had yet to say when the process ended ([AccountNotice]), such as
     * a revocation a worker found while no screen was open.
     */
    suspend fun load(again: Boolean = false): PairedServer? =
        changes.withLock {
            // Checked here, so that reading again never follows a disconnection.
            if (again && state.value != AccountState.SecretsUnavailable) return@withLock null
            val server = withContext(io) { servers.load() }
            val (credential, token) =
                try {
                    withContext(io) {
                        // Without a server or a credential the phone is unpaired: the rest goes
                        // unread, and is forgotten below.
                        val credential = server?.let { secrets.credential }
                        credential to credential?.let { secrets.sessionToken }
                    }
                } catch (ignored: GeneralSecurityException) {
                    // It may pass: everything stays as it is, the cache too, for the next try.
                    mutableState.value = AccountState.SecretsUnavailable
                    return@withLock if (again) null else server
                }
            val untold = withContext(io) { notices.read() }
            if (server == null || credential == null) {
                forgetEach(io, secrets::forgetAll, servers::clear, wipeCache)
                // A new pairing starts with an empty queue, as a new device: what was queued goes,
                // and the phone says how much did. Read again, it can find the pairing gone, as when
                // the key is.
                val dropped = withContext(io) { dropped(dropUploads) }
                show(AccountState.Unpaired(untold?.revoked == true, (untold?.droppedUploads ?: 0) + dropped))
                return@withLock null
            }
            // Signed out, the phone holds no cache, whatever ended the session: a token that will
            // never open did too.
            if (token == null) forgetEach(io, wipeCache)
            this.credential = credential
            this.token = token
            show(
                if (token == null) {
                    AccountState.SignedOut(sessionEnded = untold?.sessionEnded == true)
                } else {
                    AccountState.SignedIn(user = null, userId = withContext(io) { storedUser() })
                },
            )
            server
        }

    /**
     * Pairs this phone as [name] with the owner's one-time [code], on the server [connection] reaches
     * and [server] pins (architecture §7.4). It is paired only once the credential and the server are
     * kept. Cancelled once the server's answer is in, it keeps them all the same; cancelled before,
     * the credential the server may have issued is lost, and the code with it.
     */
    suspend fun pair(
        connection: ServerApi,
        server: PairedServer,
        code: String,
        name: String,
    ): AccountOutcome =
        try {
            val credential = connection.call { it.pairDevice(PairRequestInput(kind = PHONE, code = code, name = name)) }.credential
            if (credential == null) AccountOutcome.Refused(ApiException.INTERNAL) else keepPairing(server, credential)
        } catch (error: ApiException) {
            AccountOutcome.Refused(error.code, error.retryAfterSeconds)
        } catch (ignored: IOException) {
            AccountOutcome.Unreachable
        }

    /** Signs [login] in with [password] on this phone (AUTH-001), and keeps the session token. */
    suspend fun signIn(
        connection: ServerApi,
        login: String,
        password: String,
    ): AccountOutcome =
        try {
            val signedIn = call(connection) { it.signIn(SignInRequestInput(login = login, password = password)) }
            val token = signedIn.token
            if (token == null) {
                AccountOutcome.Refused(ApiException.INTERNAL)
            } else {
                keepSession(token, SignedInUser(signedIn.user.id, signedIn.user.displayName, signedIn.permissions.toSet()))
            }
        } catch (error: ApiException) {
            AccountOutcome.Refused(error.code, error.retryAfterSeconds)
        } catch (ignored: IOException) {
            AccountOutcome.Unreachable
        }

    /**
     * Signs the user out: the phone forgets its token and the local cache at once, then the server
     * ends the session. The phone forgets first, so that no one else works as this user on it even
     * when no host answers or the request is cut off, as when the app closes; the session then ends
     * on the server by itself. Returns whether the server answered.
     */
    suspend fun signOut(connection: ServerApi): Boolean {
        val sent = Sent(credential, token)
        if (sent.token == null) return true
        lose(sent, AccountState.SignedOut())
        return try {
            connection.call(sent.headers()) { it.signOut() }
            true
        } catch (error: ApiException) {
            if (error.code == ApiException.DEVICE_NOT_PAIRED) lose(sent, AccountState.Unpaired(revoked = true))
            true
        } catch (ignored: IOException) {
            false
        }
    }

    /**
     * Asks the server who this phone and its user are: after a restart, and when the app comes back
     * to the front, so that a revoked phone or an ended session shows at once rather than at the next
     * request. With no host answering, nothing changes.
     */
    suspend fun checkSession(connection: ServerApi) {
        if (credential == null) return
        val sent = token
        val session =
            try {
                call(connection) { it.getSession() }
            } catch (ignored: ApiException) {
                // A revoked phone or an ended session is handled in call. Signed out, UNAUTHENTICATED
                // only says that the phone is still paired.
                null
            } catch (ignored: IOException) {
                null
            }
        changes.withLock {
            if (session != null && sent != null && token == sent) {
                show(AccountState.SignedIn(SignedInUser(session.user.id, session.user.displayName, session.permissions.toSet())))
            }
        }
    }

    /**
     * Runs [request] as this phone and its user, with their credentials in its headers. When the
     * answer says that the phone was revoked or the session ended, the phone forgets what it must
     * before the [ApiException] reaches the caller.
     */
    suspend fun <T> call(
        connection: ServerApi,
        request: suspend (MotoServiceApi) -> T,
    ): T = send(Sent(credential, token)) { headers -> connection.call(headers, request) }

    /**
     * Runs [request] as [call] does, with the credentials it is to send, but only while the user
     * [userId] is the one signed in, and the server has said so: a request made for that user alone,
     * such as a queued one, whose author the server takes from the session. Under anyone else's
     * session it is never sent.
     *
     * @throws SessionChangedException when [userId] isn't signed in, and nothing was sent.
     */
    suspend fun <T> callAs(
        userId: String,
        request: suspend (headers: Map<String, String>) -> T,
    ): T {
        val sent =
            changes.withLock {
                val user = (mutableState.value as? AccountState.SignedIn)?.user
                if (user?.id == userId && token != null) Sent(credential, token) else null
            } ?: throw SessionChangedException()
        return send(sent, request)
    }

    /**
     * Whether the server said that the user signed in must change their password before anything
     * else (403 PASSWORD_CHANGE_REQUIRED), for the session the phone has now: a new session, or none,
     * clears it.
     */
    fun mustChangePassword(): Boolean = token.let { it != null && it == passwordChangeFor }

    /** The password of the user signed in changed (#155): their session goes on as before. */
    fun passwordChanged() {
        passwordChangeFor = null
    }

    /**
     * A screen has shown what the state had to say ([AccountNotice]): the next screen, or a restart,
     * no longer says it. What the phone learns later shows in its turn.
     */
    suspend fun noticeShown() {
        withContext(NonCancellable) {
            changes.withLock {
                val shown = noticeOf(mutableState.value) ?: return@withLock
                stored(io) { if (notices.read() == shown) notices.write(null) }
            }
        }
    }

    /**
     * Runs [request] with the headers of [sent], and forgets or notes what the answer says to before
     * it reaches the caller, if the phone still has what [sent] carried.
     */
    private suspend fun <T> send(
        sent: Sent,
        request: suspend (headers: Map<String, String>) -> T,
    ): T {
        try {
            return request(sent.headers())
        } catch (error: ApiException) {
            when (error.code) {
                ApiException.DEVICE_NOT_PAIRED -> lose(sent, AccountState.Unpaired(revoked = true))
                ApiException.UNAUTHENTICATED -> lose(sent, AccountState.SignedOut(sessionEnded = true))
                ApiException.PASSWORD_CHANGE_REQUIRED -> mustChange(sent)
            }
            throw error
        }
    }

    /** The server said that the password of the user [sent] was sent for must change: for that session only, if it still is. */
    private suspend fun mustChange(sent: Sent) =
        withContext(NonCancellable) {
            changes.withLock { if (sent.token != null && token == sent.token) passwordChangeFor = sent.token }
        }

    /**
     * Forgets the server and all the phone had from it, as when its user disconnects it. The phone
     * stays in the owner's list until the owner revokes it; its session, when the server can be
     * reached through [connection], ends now rather than by itself.
     */
    suspend fun forget(connection: ServerApi?) {
        val sent = Sent(credential, token)
        lose(sent, AccountState.Unpaired())
        if (connection == null || sent.token == null) return
        try {
            connection.call(sent.headers()) { it.signOut() }
        } catch (ignored: ApiException) {
            // Over already.
        } catch (ignored: IOException) {
            // It ends by itself.
        }
    }

    /** Keeps the [credential] the server paired this phone with, and the [server] that did; once it has, the phone is paired. */
    private suspend fun keepPairing(
        server: PairedServer,
        credential: String,
    ): AccountOutcome =
        withContext(NonCancellable) {
            changes.withLock {
                // Nothing queued for another pairing ever reaches this one: while the old queue
                // stays, the phone keeps no new pairing.
                if (!stored(io) { dropUploads() }) return@withLock AccountOutcome.NotKept
                val kept =
                    stored(io) {
                        // The old key goes too, so that the credential is sealed with a new one.
                        secrets.forgetAll()
                        secrets.saveCredential(credential)
                        servers.save(server)
                    }
                if (kept) {
                    this@Account.credential = credential
                    token = null
                    show(AccountState.SignedOut())
                    AccountOutcome.Done
                } else {
                    // Half kept would read as unpaired anyway: nothing of it stays.
                    forgetEach(io, secrets::forgetAll, servers::clear)
                    AccountOutcome.NotKept
                }
            }
        }

    /** Keeps the session [token] of [user], and whose it is; once it has, the user is signed in. */
    private suspend fun keepSession(
        token: String,
        user: SignedInUser,
    ): AccountOutcome =
        withContext(NonCancellable) {
            changes.withLock {
                if (credential != null && stored(io) { secrets.saveSession(token, user.id) }) {
                    this@Account.token = token
                    show(AccountState.SignedIn(user))
                    AccountOutcome.Done
                } else {
                    // Half kept would read as signed out anyway: nothing of it stays.
                    forgetEach(io, secrets::forgetSession)
                    AccountOutcome.NotKept
                }
            }
        }

    /**
     * Forgets what the phone no longer has once it is [then]: everything from the server once it is
     * unpaired, the session token once it is signed out, and the local cache either way. What a
     * request [sent] learns too late, after the phone paired or signed in anew, changes nothing.
     */
    private suspend fun lose(
        sent: Sent,
        then: AccountState,
    ) = withContext(NonCancellable) {
        changes.withLock {
            val stillSo =
                when (then) {
                    is AccountState.Unpaired -> !then.revoked || (sent.credential != null && credential == sent.credential)
                    else -> sent.token != null && token == sent.token
                }
            if (!stillSo) return@withLock
            if (then is AccountState.Unpaired) credential = null
            token = null
            show(
                if (then is AccountState.Unpaired) {
                    forgetEach(io, secrets::forgetAll, servers::clear, wipeCache)
                    val dropped = withContext(io) { dropped(dropUploads) }
                    if (then.revoked) then.copy(droppedUploads = dropped) else then
                } else {
                    forgetEach(io, secrets::forgetSession, wipeCache)
                    then
                },
            )
        }
    }

    /**
     * Has the phone be [state], under [changes], once it has kept what the state has yet to say
     * ([AccountNotice]), so that it outlives the process: a state that says nothing forgets what an
     * earlier one said, which no longer holds.
     */
    private suspend fun show(state: AccountState) {
        val notice = noticeOf(state)
        stored(io) { if (notices.read() != notice) notices.write(notice) }
        mutableState.value = state
    }

    /** The id of the user whose session the phone keeps; null when it can't say for now, as it is only what the screens show. */
    private fun storedUser(): String? =
        try {
            secrets.sessionUser
        } catch (ignored: GeneralSecurityException) {
            null
        }

    private companion object {
        const val PHONE = "phone"
    }
}

/** Runs [write] on [io], off the main thread; false if the phone couldn't keep or forget it. */
private suspend fun stored(
    io: CoroutineDispatcher,
    write: () -> Unit,
): Boolean =
    withContext(io) {
        try {
            write()
            true
        } catch (ignored: IOException) {
            false
        } catch (ignored: GeneralSecurityException) {
            false
        }
    }

/** What [drop] deleted: 0 when it couldn't, since the next start, which finds the phone unpaired, deletes it again. */
private fun dropped(drop: () -> Int): Int =
    try {
        drop()
    } catch (ignored: IOException) {
        0
    }

/**
 * Runs each of [steps] on [io], the rest even when one fails, so that as much as can goes. What
 * stays of a pairing is forgotten at the next start, which finds it incomplete.
 */
private suspend fun forgetEach(
    io: CoroutineDispatcher,
    vararg steps: () -> Unit,
) {
    for (step in steps) stored(io, step)
}

/** The user a request was made for isn't the one signed in on the phone: it went unsent. */
class SessionChangedException : Exception("The user a request was made for isn't signed in")

/** The credentials a request carried, to tell afterwards whether the phone still has them. */
private class Sent(
    val credential: String?,
    val token: String?,
) {
    fun headers(): Map<String, String> =
        buildMap {
            credential?.let { put(DEVICE_HEADER, it) }
            token?.let { put(SESSION_HEADER, it) }
        }
}

/** The header that carries the device credential: the phone's equivalent of a PC's device cookie. */
const val DEVICE_HEADER = "X-Motoservice-Device"

/** The header that carries the session token. */
const val SESSION_HEADER = "X-Motoservice-Session"

/** The permission to look scanned codes up. */
private const val SCAN_RESOLVE = "scan.resolve"

/** The permission to see vehicles, with their readings (docs/modules/vehicles.md). */
const val VEHICLES_READ = "vehicles.read"

/** The permission to see clients, their phones included (docs/modules/clients.md). */
const val CLIENTS_READ = "clients.read"
