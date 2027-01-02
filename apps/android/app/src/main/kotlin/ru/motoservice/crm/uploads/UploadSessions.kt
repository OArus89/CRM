package ru.motoservice.crm.uploads

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import ru.motoservice.crm.account.Account
import java.io.IOException

/**
 * What sessions do to the upload queue (architecture §13; docs/modules/work-orders.md, App):
 * - a user's items go only while they are signed in; signed out, they wait for the user's next
 *   sign-in on the phone, for [KEEP_MILLIS], and are then deleted, which that sign-in says;
 * - when the server says that the user's password must change, their items wait until they sign in
 *   again or change it ([resume]): [Account] notes it for the session it was said of;
 * - signing out, the user may delete their items that wait first ([discard]);
 * - unpaired, the phone deletes every user's items: [Account] does, through [UploadStore.dropAll].
 */
class UploadSessions(
    private val store: UploadStore,
    private val account: Account,
    private val scheduler: UploadScheduler,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    // What the last settling asked WorkManager for, so that an unchanged time isn't asked again.
    @Volatile
    private var expiry: Long? = UNKNOWN

    /**
     * Whether the items of [user] wait for them to sign in again, or change their password: the
     * server said that it must change first (403 PASSWORD_CHANGE_REQUIRED), in their session.
     */
    fun paused(user: String): Boolean = account.signedInUser() == user && account.mustChangePassword()

    /**
     * The password of the user signed in changed (#155): their items go again, as after signing in,
     * since their session goes on.
     */
    fun resume() {
        account.passwordChanged()
        scheduler.sendNow()
    }

    /**
     * How many items of [user] wait to be sent, stuck ones too, as last read: what signing out asks
     * about. A refused one waits for nothing.
     */
    fun countOf(user: String): Int = store.items.value.count { it.owner == user && it.state != UploadState.REFUSED }

    /**
     * The queue at the account's state now: the items of users signed out for [KEEP_MILLIS] go, and
     * the others' clocks start or stop. At each change of the account's state, and at each run. A
     * queue the phone can't read or keep stays as it is, until the next time.
     */
    suspend fun settle() {
        val signedIn = account.signedInAs()
        val settled = kept { store.change { queue -> queue.settled(signedIn, clock()).let { it to it } } } ?: return
        expireAt(settled.nextExpiry())
    }

    /**
     * [user] signed in on the phone: their items go now, whatever paused them, and their clock stops.
     * Returns whether their items were deleted for their age while they were signed out, which the
     * screen then says, once.
     */
    suspend fun signedIn(user: String): Boolean {
        val settled =
            kept {
                store.change { queue ->
                    val settled = queue.settled(SignedInAs.User(user), clock())
                    val expired = settled.owner(user)?.expired == true
                    val told = if (expired) settled.withOwner(user) { it.copy(expired = false) } else settled
                    told to (told to expired)
                }
            }
        scheduler.sendNow()
        settled?.let { (queue, _) -> expireAt(queue.nextExpiry()) }
        return settled?.second == true
    }

    /**
     * Deletes the items of [user] that wait to be sent, stuck ones too, as they sign out and ask to:
     * those signing out counted ([countOf]). One on its way to the server is waited for, so that none
     * is sent afterwards. Returns how many went.
     *
     * @throws IOException when the phone couldn't delete them: they stay.
     */
    suspend fun discard(user: String): Int =
        withContext(Dispatchers.IO) {
            store.change(waitFor = { it.owner == user }) { queue ->
                val waiting = { item: QueuedItem -> item.owner == user && item.state != UploadState.REFUSED }
                queue.without(waiting) to queue.items.count(waiting)
            }
        }

    private fun expireAt(time: Long?) {
        if (time == expiry) return
        scheduler.expireAt(time)
        expiry = time
    }

    private companion object {
        /** Before the first settling in this process, when WorkManager may hold any time, or none. */
        const val UNKNOWN = Long.MIN_VALUE
    }
}

/** What [block] returns, on the IO dispatcher; null when the phone couldn't read or keep the queue. */
internal suspend fun <T> kept(block: () -> T): T? =
    withContext(Dispatchers.IO) {
        try {
            block()
        } catch (ignored: IOException) {
            null
        }
    }
