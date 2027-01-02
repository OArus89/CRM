package ru.motoservice.crm.uploads

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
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
     * Sends [request] with [headers], and its Idempotency-Key. An [IOException] means no HTTP answer
     * came, from any host; an [ApiException], that the server refused.
     */
    suspend fun send(
        headers: Map<String, String>,
        request: QueuedRequest,
    )
}

/** What the upload queue needs of the phone: whether it has a network, and the server it is paired with. */
interface UploadLink {
    /** Whether the phone has a network at all: without one, nothing is tried, and no try counts. */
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
 * - 5xx, 408, or 429: a failed try, which goes again after its backoff, or the Retry-After when that
 *   is longer, and after [MAX_TRIES] is stuck; so is a record the phone fails to open;
 * - no HTTP answer at all, as off the workshop's network: no try counts, and the run ends, as without
 *   a network; WorkManager runs it again with backoff, and at once when a network is back;
 * - 401 DEVICE_NOT_PAIRED or UNAUTHENTICATED: [Account] drops or keeps the queue as it drops the
 *   pairing or the session, and nothing more goes;
 * - 403 PASSWORD_CHANGE_REQUIRED: the user's items wait ([UploadSessions.paused]);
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
     * Sends what goes now. Something queued or retried while it runs goes in the same run; an item
     * whose try failed waits out its backoff, which no run shortens.
     */
    suspend fun run(): SendResult =
        running.withLock {
            try {
                var result: SendResult
                do {
                    busy = true
                    again = false
                    result = attempt()
                    // From here on, what is queued starts a run of its own.
                    busy = false
                } while (again)
                result
            } finally {
                busy = false
            }
        }

    private suspend fun attempt(): SendResult =
        try {
            sessions.settle()
            val server = withContext(Dispatchers.IO) { link.server() }
            val owner = server?.let { owner(it) }
            when {
                server == null -> SendResult.DONE
                owner == null -> unnamed()
                sessions.paused(owner) -> SendResult.DONE
                !link.online() -> if (store.current().pending(owner)) SendResult.RETRY else SendResult.DONE
                else -> sendAs(owner, server)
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
    ): SendResult {
        var goOn = true
        while (goOn) {
            val item = withContext(Dispatchers.IO) { store.take(owner, clock()) } ?: break
            val outcome = sendAndLand(server, item)
            // With no host answering, the next would fare no better: nothing more goes now.
            goOn = outcome != Outcome.Unreachable && outcome != Outcome.Stop
        }
        val still = account.signedInAs() == SignedInAs.User(owner) && !sessions.paused(owner)
        return if (still && store.current().pending(owner)) SendResult.RETRY else SendResult.DONE
    }

    /**
     * Sends [item], which is on its way to the server until then, and keeps what became of it,
     * whatever happened, so that a change waiting for it goes ahead ([UploadStore.change]).
     */
    private suspend fun sendAndLand(
        server: UploadServer,
        item: QueuedItem,
    ): Outcome {
        var outcome: Outcome = Outcome.Stop
        try {
            outcome = send(server, item)
        } finally {
            val now = clock()
            val after = outcome
            withContext(NonCancellable + Dispatchers.IO) { store.landed(item.id) { it.after(item.id, after, now) } }
        }
        return outcome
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
            // The Keystore didn't open it, which may pass: a failed try, as any other.
            Outcome.Failed(null)
        } catch (ignored: SessionChangedException) {
            Outcome.Stop
        } catch (ignored: IOException) {
            Outcome.Unreachable
        } catch (error: ApiException) {
            outcomeOf(error)
        }

    private fun outcomeOf(error: ApiException): Outcome =
        when {
            // The account forgets what the answer says to, or notes it, if it still has the session.
            error.code in STOPPING_CODES -> Outcome.Stop
            error.status >= HTTP_SERVER_ERROR || error.status in RETRIED_STATUSES ->
                Outcome.Failed(error.retryAfterSeconds?.let(TimeUnit.SECONDS::toMillis))
            error.status >= HTTP_CLIENT_ERROR -> Outcome.Refused(error.code)
            // Not an answer the API gives: a failed try, to be safe.
            else -> Outcome.Failed(null)
        }

    private companion object {
        const val HTTP_CLIENT_ERROR = 400
        const val HTTP_SERVER_ERROR = 500

        /** What ends the run: a revocation, an ended session, and a password to change first. */
        val STOPPING_CODES =
            setOf(ApiException.DEVICE_NOT_PAIRED, ApiException.UNAUTHENTICATED, ApiException.PASSWORD_CHANGE_REQUIRED)

        /** Request Timeout and Too Many Requests: the server may take it later. */
        val RETRIED_STATUSES = setOf(408, 429)
    }
}

/** What became of sending an item. */
private sealed interface Outcome {
    data object Sent : Outcome

    data class Failed(
        val retryAfterMillis: Long?,
    ) : Outcome

    /** No HTTP answer came: as without a network, no try counts. */
    data object Unreachable : Outcome

    data class Refused(
        val code: String,
    ) : Outcome

    /** Nothing was sent, or what the answer said is the account's to act on. */
    data object Stop : Outcome
}

/** The queue once the item [id] came back from the server with [outcome], at [now]. */
private fun QueueFile.after(
    id: String,
    outcome: Outcome,
    now: Long,
): QueueFile =
    when (outcome) {
        Outcome.Sent -> withoutItem(id)
        is Outcome.Failed -> replaced(id) { it.failed(now, outcome.retryAfterMillis) }
        is Outcome.Refused -> replaced(id) { it.refused(outcome.code) }
        // It reached no server, or nothing was sent: it waits as it was.
        Outcome.Unreachable, Outcome.Stop -> this
    }

/** The queue as the phone keeps it, read off the main thread. */
private suspend fun UploadStore.current(): QueueFile = withContext(Dispatchers.IO) { read() }

/** The queue with the item [id] changed by [change], if it still holds it. */
internal fun QueueFile.replaced(
    id: String,
    change: (QueuedItem) -> QueuedItem,
): QueueFile = copy(items = items.map { if (it.id == id) change(it) else it })
