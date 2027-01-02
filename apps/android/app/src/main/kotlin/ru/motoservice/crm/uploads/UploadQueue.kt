package ru.motoservice.crm.uploads

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.AccountState
import java.io.IOException
import java.security.GeneralSecurityException
import java.util.UUID

/** Has the queue's items sent, through WorkManager in the app ([WorkUploadScheduler]), or a fake in tests. */
interface UploadScheduler {
    /** Sends what waits now, and again, with backoff, while tries fail. */
    fun sendNow()

    /** Deletes the items kept past their days, at [time], in epoch milliseconds; null when none are kept. */
    fun expireAt(time: Long?)
}

/**
 * The upload queue (architecture §13; docs/modules/work-orders.md, App) as the screens use it:
 * requests made now, and sent once the server answers, each with the Idempotency-Key made with it,
 * so that none is posted twice (spec §15, case 5). Each item belongs to the user who made it, and
 * goes only under their session ([UploadSender]); another user signed in on the phone neither sees it
 * nor sends it. What sessions do to it is in [UploadSessions].
 */
class UploadQueue(
    private val store: UploadStore,
    private val account: Account,
    private val scheduler: UploadScheduler,
) {
    /** Every user's items, as the phone keeps them: a screen shows only those of the user signed in. */
    val items: StateFlow<List<QueuedItem>> get() = store.items

    /**
     * Queues [request] for the user signed in, and has it sent. Returns the item's id, or null when no
     * one is signed in, or the server hasn't yet said who, so that it has no owner, or the phone was
     * unpaired or someone else signed in meanwhile: nothing is queued.
     *
     * @throws IOException or [GeneralSecurityException] when the phone couldn't keep it: nothing is
     *   queued, and the screen keeps what was typed.
     */
    suspend fun enqueue(request: UploadRequest): String? {
        val generation = store.generation
        val owner = account.signedInUser() ?: return null
        val id = UUID.randomUUID().toString()
        val sent = QueuedRequest(request.method, request.path, request.body, UUID.randomUUID().toString(), request.label)
        val queued =
            withContext(Dispatchers.IO) {
                store.change { queue ->
                    // Sealed under the queue's lock, so that no drop deletes the key between sealing
                    // and keeping, then checked, so that nothing made before a drop, or for a user no
                    // longer signed in, joins the queue.
                    val sealed = store.seal(id, owner, request.group, request.kind, sent)
                    if (store.generation != generation || account.signedInUser() != owner) {
                        queue to false
                    } else {
                        val item = QueuedItem(id, owner, request.group, request.kind, queue.nextSeq, sealed = sealed)
                        queue.copy(nextSeq = queue.nextSeq + 1, items = queue.items + item) to true
                    }
                }
            }
        if (queued) scheduler.sendNow()
        return id.takeIf { queued }
    }

    /**
     * Tries the stuck item [id] of the user signed in again, from the start. False when it isn't
     * theirs, or isn't stuck.
     *
     * @throws IOException when the phone couldn't keep the change.
     */
    suspend fun retry(id: String): Boolean {
        val retried = changeMine(id) { item -> if (item.state == UploadState.STUCK) item.retried() else null }
        if (retried) scheduler.sendNow()
        return retried
    }

    /**
     * Deletes the item [id] of the user signed in, once it is stuck or refused: one that waits is on
     * its way, and one being sent is waited for. False when it isn't theirs, or waits.
     *
     * @throws IOException when the phone couldn't keep the change.
     */
    suspend fun delete(id: String): Boolean = changeMine(id) { item -> if (item.state == UploadState.WAITING) null else DELETED }

    /**
     * What the list of unsent records calls the item [id] of the user signed in; null when it isn't
     * theirs, or the phone can't open it.
     */
    suspend fun label(id: String): String? {
        val owner = account.userOnPhone() ?: return null
        return withContext(Dispatchers.IO) {
            try {
                store
                    .read()
                    .items
                    .firstOrNull { it.id == id && it.owner == owner }
                    ?.let(store::open)
                    ?.label
            } catch (ignored: IOException) {
                null
            } catch (ignored: GeneralSecurityException) {
                null
            }
        }
    }

    /** Has what waits sent, if anything does: as the app starts, once someone is signed in, and once a network is back. */
    suspend fun wake() {
        val waiting =
            withContext(Dispatchers.IO) {
                try {
                    store.read().items.any { it.state == UploadState.WAITING }
                } catch (ignored: IOException) {
                    false
                }
            }
        if (waiting) scheduler.sendNow()
    }

    /**
     * Has what waits sent each time the phone has someone signed in anew, or the server names them: after
     * a start, once the phone's secrets open after the Keystore failed to open them (#69), and once a
     * session check answers, while nothing went. It follows the account's state until cancelled.
     */
    suspend fun sendOnSignIn() =
        account.state
            .map { state -> if (state is AccountState.SignedIn) state.seenByQueue() else null }
            .distinctUntilChanged()
            .collect { signedIn -> if (signedIn != null) wake() }

    /**
     * Changes the item [id] of the user signed in by [change], which returns it changed, [DELETED], or
     * null to leave it, once it is no longer on its way to the server. Whether it changed. The list
     * shows the user's items after a restart, before the server names the user, and so does this.
     */
    private suspend fun changeMine(
        id: String,
        change: (QueuedItem) -> QueuedItem?,
    ): Boolean {
        val owner = account.userOnPhone() ?: return false
        return withContext(Dispatchers.IO) {
            store.change(waitFor = { it.id == id }) { queue ->
                val item = queue.items.firstOrNull { it.id == id && it.owner == owner }
                when (val changed = item?.let(change)) {
                    null -> queue to false
                    DELETED -> queue.copy(items = queue.items - item) to true
                    else -> queue.copy(items = queue.items.map { if (it.id == id) changed else it }) to true
                }
            }
        }
    }

    private companion object {
        /** What [changeMine] returns for an item to delete. */
        val DELETED = QueuedItem(id = "", owner = "", kind = "", seq = 0, sealed = "")
    }
}

/** The id of the user signed in, once the server has said who: the owner of what they queue, and whose items go. */
internal fun Account.signedInUser(): String? = (state.value as? AccountState.SignedIn)?.user?.id

/**
 * The id of the user signed in, as the phone keeps it with their session: after a restart, before the
 * server has said who, too. Whose items the phone shows, counts, retries and deletes.
 */
internal fun Account.userOnPhone(): String? = (state.value as? AccountState.SignedIn)?.userId

/**
 * Who is signed in, as the queue sees it. While the phone's secrets don't open, no one can say: the
 * queue stays as it is, and nothing goes, until they open (#69).
 */
internal fun Account.signedInAs(): SignedInAs = state.value.seenByQueue()

private fun AccountState.seenByQueue(): SignedInAs =
    when (this) {
        is AccountState.SignedIn -> user?.let { SignedInAs.User(it.id) } ?: SignedInAs.Unknown
        AccountState.SecretsUnavailable -> SignedInAs.Unknown
        is AccountState.SignedOut, is AccountState.Unpaired -> SignedInAs.Nobody
    }
