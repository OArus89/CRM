package ru.motoservice.crm.uploads

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.account.SessionChangedException
import ru.motoservice.crm.api.ApiException
import ru.motoservice.crm.server.ServerApi
import java.io.IOException
import java.security.GeneralSecurityException
import java.util.concurrent.TimeUnit

/** The paired server, as the upload queue sends to it: through [PairedUploadLink] in the app, a fake in tests. */
interface UploadServer : ServerApi {
    /**
     * Sends [request] with [headers], and its Idempotency-Key. An [IOException] means no host
     * answered; an [ApiException], that the server refused.
     */
    suspend fun send(
        headers: Map<String, String>,
        request: QueuedRequest,
    )
}

/** What the upload queue needs of the phone: whether it has a network, and the server it is paired with. */
interface UploadLink {
    /** Whether the phone has a network at all: without one, nothing is tried, and no try fails. */
    fun online(): Boolean

    /** The paired server; null when the phone isn't paired. */
    fun server(): UploadServer?
}

/** How a run of [UploadSender] ended, which decides whether WorkManager runs it again. */
enum class SendResult {
    /** Nothing goes without the user, or another sign-in: WorkManager runs it again when asked. */
    DONE,

    /** Something waits to go, later: WorkManager runs it again, with backoff. */
    RETRY,
}

/**
 * Sends the items of the user signed in, as [UploadWorker] asks (docs/modules/work-orders.md, App):
 * the head of each group, in the order made, each under that user's session and with the
 * Idempotency-Key made with it. What the server answers decides what becomes of it:
 * - 2xx: sent, and gone from the phone;
 * - no host answering, 5xx, 408, or 429 after its Retry-After: a failed try, which goes again, and
 *   after [MAX_TRIES] is stuck; no host answering is a failed try for every item this run would send;
 * - 401 DEVICE_NOT_PAIRED or UNAUTHENTICATED: [Account] drops or keeps the queue as it drops the
 *   pairing or the session, and nothing more goes;
 * - 403 PASSWORD_CHANGE_REQUIRED: the user's items wait ([UploadSessions.pause]);
 * - any other 4xx: refused, with its code, and never sent again; the items behind it go on.
 *
 * Another user's items never go: each request goes under its owner's session only, or not at all.
 * While the phone's secrets don't open ([AccountState.SecretsUnavailable]), nothing goes: the queue
 * waits as it is until they open, and someone is signed in again (#69).
 */
class UploadSender(
    private val store: UploadStore,
    private val account: Account,
    private val sessions: UploadSessions,
    private val link: UploadLink,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val running = Mutex()

    @Volatile
    private var busy = false

    @Volatile
    private var again = false

    /**
     * Has a run under way look at the queue once more before it ends, as when an item was queued or
     * retried meanwhile; false when none is, and WorkManager must start one.
     */
    fun rerunIfRunning(): Boolean {
        if (!busy) return false
        again = true
        // It may have ended meanwhile, and missed the flag.
        return busy
    }

    /**
     * Sends what goes now. Something queued or retried while it runs goes in the same run, and an
     * item tried once in a run isn't tried again in it.
     */
    suspend fun run(): SendResult =
        running.withLock {
            val tried = mutableSetOf<String>()
            try {
                var result: SendResult
                do {
                    busy = true
                    again = false
                    result = attempt(tried)
                    // From here on, what is queued starts a run of its own.
                    busy = false
                } while (again)
                result
            } finally {
                busy = false
            }
        }

    private suspend fun attempt(tried: MutableSet<String>): SendResult =
        try {
            sessions.settle()
            val server = withContext(Dispatchers.IO) { link.server() }
            val owner = server?.let { owner(it) }
            when {
                server == null -> SendResult.DONE
                owner == null -> unnamed()
                sessions.paused(owner) -> SendResult.DONE
                !link.online() -> if (store.current().pending(owner)) SendResult.RETRY else SendResult.DONE
                else -> sendAs(owner, server, tried)
            }
        } catch (ignored: IOException) {
            // The queue's own file: the next run reads it again.
            SendResult.RETRY
        }

    /**
     * The user signed in, once the server has said who: after a restart, the phone asks it first.
     * Null when no one is signed in, or the server can't say.
     */
    private suspend fun owner(server: UploadServer): String? {
        if (account.signedInUser() == null && account.state.value is AccountState.SignedIn) account.checkSession(server)
        return account.signedInUser()
    }

    /** No one the server has named is signed in: while someone is, the run waits for the server to say who. */
    private suspend fun unnamed(): SendResult =
        if (account.state.value is AccountState.SignedIn && store.current().items.any { it.state == UploadState.WAITING }) {
            SendResult.RETRY
        } else {
            SendResult.DONE
        }

    /** Sends [owner]'s items that go now; again later while some wait, and they are still signed in. */
    private suspend fun sendAs(
        owner: String,
        server: UploadServer,
        tried: MutableSet<String>,
    ): SendResult {
        var goOn = true
        while (goOn) {
            val item = store.current().dueHeads(owner, clock(), tried).firstOrNull() ?: break
            tried += item.id
            goOn = keep(owner, item, send(server, item), tried)
        }
        val still = account.signedInAs() == SignedInAs.User(owner) && !sessions.paused(owner)
        return if (still && store.current().pending(owner)) SendResult.RETRY else SendResult.DONE
    }

    /** Keeps what became of [item]. False once nothing more goes in this run. */
    private suspend fun keep(
        owner: String,
        item: QueuedItem,
        outcome: Outcome,
        tried: MutableSet<String>,
    ): Boolean {
        when (outcome) {
            Outcome.Sent -> store.update { it.withoutItem(item.id) }
            is Outcome.Failed -> fail(item, outcome.retryAfterMillis)
            is Outcome.Refused -> store.update { queue -> queue.replaced(item.id) { it.refused(outcome.code) } }
            Outcome.Unreachable -> {
                fail(item, null)
                // What this run would send next fails the same way: every group counts the try.
                val due = store.current().dueHeads(owner, clock(), tried)
                due.forEach { fail(it, null) }
                tried += due.map { it.id }
            }
            Outcome.Stop -> Unit
        }
        return outcome != Outcome.Unreachable && outcome != Outcome.Stop
    }

    /** What became of sending [item] under its owner's session, the only one it ever goes under. */
    private suspend fun send(
        server: UploadServer,
        item: QueuedItem,
    ): Outcome =
        try {
            val request = withContext(Dispatchers.IO) { store.open(item) }
            if (request == null) {
                Outcome.Refused(UNREADABLE)
            } else {
                account.callAs(item.owner) { headers -> server.send(headers, request) }
                Outcome.Sent
            }
        } catch (ignored: GeneralSecurityException) {
            // The Keystore failed, which may pass: a failed try, as any other.
            Outcome.Failed(null)
        } catch (ignored: SessionChangedException) {
            Outcome.Stop
        } catch (ignored: IOException) {
            Outcome.Unreachable
        } catch (error: ApiException) {
            outcomeOf(item.owner, error)
        }

    private fun outcomeOf(
        owner: String,
        error: ApiException,
    ): Outcome =
        when {
            error.code == ApiException.DEVICE_NOT_PAIRED || error.code == ApiException.UNAUTHENTICATED -> Outcome.Stop
            error.code == PASSWORD_CHANGE_REQUIRED -> {
                sessions.pause(owner)
                Outcome.Stop
            }
            error.status >= HTTP_SERVER_ERROR || error.status in RETRIED_STATUSES ->
                Outcome.Failed(error.retryAfterSeconds?.let(TimeUnit.SECONDS::toMillis))
            error.status >= HTTP_CLIENT_ERROR -> Outcome.Refused(error.code)
            // Not an answer the API gives: a failed try, to be safe.
            else -> Outcome.Failed(null)
        }

    private suspend fun fail(
        item: QueuedItem,
        retryAfterMillis: Long?,
    ) = store.update { queue -> queue.replaced(item.id) { it.failed(clock(), retryAfterMillis) } }

    private sealed interface Outcome {
        data object Sent : Outcome

        data class Failed(
            val retryAfterMillis: Long?,
        ) : Outcome

        data object Unreachable : Outcome

        data class Refused(
            val code: String,
        ) : Outcome

        data object Stop : Outcome
    }

    private companion object {
        const val PASSWORD_CHANGE_REQUIRED = "PASSWORD_CHANGE_REQUIRED"
        const val HTTP_CLIENT_ERROR = 400
        const val HTTP_SERVER_ERROR = 500

        /** Request Timeout and Too Many Requests: the server may take it later. */
        val RETRIED_STATUSES = setOf(408, 429)
    }
}

/** The queue as the phone keeps it, read off the main thread. */
private suspend fun UploadStore.current(): QueueFile = withContext(Dispatchers.IO) { read() }

/** Changes the queue by [transform], off the main thread. */
private suspend fun UploadStore.update(transform: (QueueFile) -> QueueFile) =
    withContext(Dispatchers.IO) { change { transform(it) to Unit } }

/** The queue with the item [id] changed by [change], if it still holds it. */
internal fun QueueFile.replaced(
    id: String,
    change: (QueuedItem) -> QueuedItem,
): QueueFile = copy(items = items.map { if (it.id == id) change(it) else it })
