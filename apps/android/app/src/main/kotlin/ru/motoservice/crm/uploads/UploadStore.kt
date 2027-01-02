package ru.motoservice.crm.uploads

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import ru.motoservice.crm.account.SecretCipher
import java.io.File
import java.io.IOException
import java.security.GeneralSecurityException
import java.util.Base64
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * The alias of the Keystore key that seals the upload queue, and nothing else. It is the queue's own:
 * the account's key ([ru.motoservice.crm.account.ACCOUNT_KEY_ALIAS]) goes whenever the phone forgets
 * its secrets, and this one only with the queue ([UploadStore.dropAll]).
 */
const val UPLOAD_KEY_ALIAS = "upload_queue"

/**
 * The upload queue as the phone keeps it (architecture §13): one file in [directory], in the app's
 * private storage that backups leave out, written whole for each change ([QueueDisk]).
 *
 * What each item sends, its Idempotency-Key and its label are sealed by [cipher], a Keystore key of
 * the queue's own ([UPLOAD_KEY_ALIAS]) as the device credential's is, and open only for that item,
 * its owner, group and kind. Whose an item is and where it stands are in the clear, so that the queue
 * can be ordered and counted unopened. A runtime error from the Keystore goes no further than here,
 * as in [ru.motoservice.crm.account.DeviceSecrets], so it never crashes the app.
 *
 * The item being sent is marked as on its way to the server ([take], [landed]), so that a change that
 * deletes a user's items waits for it ([change]), and nothing deleted is sent afterwards.
 *
 * It outlives a session, and goes with the pairing ([dropAll]). Its calls block: make them off the
 * main thread. One store per file: the app keeps one, in [ru.motoservice.crm.AppGraph].
 */
class UploadStore(
    directory: File,
    private val cipher: SecretCipher,
) {
    private val disk = QueueDisk(directory)
    private val lock = ReentrantLock()
    private val landing = lock.newCondition()
    private var queue: QueueFile? = null
    private val mutableItems = MutableStateFlow<List<QueuedItem>>(emptyList())

    // The id of the item on its way to the server, if one is, and how many changes wait for it.
    private var onTheWire: String? = null
    private var waiting = 0

    /** Every user's items, as last read or kept: empty until the queue is first read. */
    val items: StateFlow<List<QueuedItem>> = mutableItems.asStateFlow()

    /**
     * Each [dropAll] starts a new generation of the queue: what was made for an older one, and
     * sealed with a key that went with it, never joins it.
     */
    @Volatile
    var generation: Long = 0
        private set

    /**
     * The queue as the phone keeps it.
     *
     * @throws IOException when the phone can't read it.
     */
    fun read(): QueueFile = lock.withLock { loaded() }

    /**
     * Changes the queue by [change], which returns it changed and what to answer, and keeps it before
     * it returns. When the phone can't keep it, the queue stays as it was.
     *
     * With [waitFor], it first waits while an item that [waitFor] matches is on its way to the server,
     * for as long as a request can take, and no other item starts meanwhile, so that no item [change]
     * deletes is sent afterwards.
     *
     * @throws IOException when the phone can't read or keep it, or such an item stays on its way.
     */
    fun <R> change(
        waitFor: ((QueuedItem) -> Boolean)? = null,
        change: (QueueFile) -> Pair<QueueFile, R>,
    ): R =
        lock.withLock {
            if (waitFor != null) awaitLanding(waitFor)
            val current = loaded()
            val (changed, answer) = change(current)
            if (changed != current) {
                disk.write(changed)
                queue = changed
                mutableItems.value = changed.items
            }
            answer
        }

    /**
     * The first of [owner]'s items that goes at [now] ([dueHeads]), marked as on its way to the
     * server until it has [landed]; null when none goes, or a change waits for one that was.
     *
     * @throws IOException when the phone can't read the queue.
     */
    fun take(
        owner: String,
        now: Long,
    ): QueuedItem? =
        lock.withLock {
            if (waiting > 0) return@withLock null
            loaded().dueHeads(owner, now).firstOrNull()?.also { onTheWire = it.id }
        }

    /**
     * The item [id] that was taken is back from the server, or was never sent: [change] keeps what
     * became of it, and it is no longer on its way, whether or not the phone could keep that.
     *
     * @throws IOException when the phone couldn't keep the change: the queue stays as it was.
     */
    fun landed(
        id: String,
        change: (QueueFile) -> QueueFile,
    ) = lock.withLock {
        try {
            change { change(it) to Unit }
        } finally {
            if (onTheWire == id) onTheWire = null
            landing.signalAll()
        }
    }

    /**
     * Forgets every user's items, and all the queue kept about them, as when the phone is unpaired,
     * and starts a new [generation]. The key goes too, as far as the Keystore lets it, as the
     * account's goes with what it sealed: the next item is sealed with a new one, even when the old
     * one no longer works at all (#69). Returns how many items it held.
     *
     * It doesn't wait for an item on its way: the account has forgotten the credentials first, so
     * nothing more is sent, and the account's lock, which the sending may need, is held meanwhile.
     *
     * @throws IOException when the phone can't delete them: they stay, and so does the key.
     */
    fun dropAll(): Int =
        lock.withLock {
            val held =
                try {
                    loaded().items.size
                } catch (ignored: IOException) {
                    // Unreadable, or a newer app's, and deleted all the same.
                    0
                }
            disk.erase()
            generation++
            queue = QueueFile()
            mutableItems.value = emptyList()
            cipher.deleteKeyQuietly()
            held
        }

    /**
     * [request] sealed for the item [id] of [owner], in [group], of [kind].
     *
     * @throws GeneralSecurityException when the Keystore refuses.
     */
    @Suppress("TooGenericExceptionCaught")
    fun seal(
        id: String,
        owner: String,
        group: String?,
        kind: String,
        request: QueuedRequest,
    ): String {
        val plain = json.encodeToString(QueuedRequest.serializer(), request).toByteArray(Charsets.UTF_8)
        val sealed =
            try {
                cipher.seal(plain, slot(id, owner, group, kind))
            } catch (error: RuntimeException) {
                // A ProviderException, or the NullPointerException of a restarting keystore daemon.
                throw GeneralSecurityException("The Keystore refused to seal an upload", error)
            }
        return Base64.getEncoder().encodeToString(sealed)
    }

    /**
     * What [item] sends, or null when it isn't a record this app wrote: not Base64, or opened but
     * not a request.
     *
     * @throws GeneralSecurityException when the Keystore doesn't open it, whatever it says: a try
     *   that failed, never a refusal, since a failure that passes can read as a key that is gone, on
     *   Android 8-11 (#151), or as a runtime error, such as keystore2's IllegalThreadStateException.
     *   A record changed, moved to another owner, group or kind, or whose key is truly gone, so
     *   fails ten tries, and the user deletes it.
     */
    @Suppress("TooGenericExceptionCaught")
    fun open(item: QueuedItem): QueuedRequest? {
        val sealed =
            try {
                Base64.getDecoder().decode(item.sealed)
            } catch (ignored: IllegalArgumentException) {
                return null
            }
        val plain =
            try {
                cipher.open(sealed, slot(item.id, item.owner, item.group, item.kind))
            } catch (error: RuntimeException) {
                // A ProviderException, the NullPointerException of a restarting keystore daemon, or an
                // IllegalArgumentException such as keystore2's IllegalThreadStateException: it may pass.
                throw GeneralSecurityException("The Keystore failed to open an upload", error)
            }
        return try {
            json.decodeFromString(QueuedRequest.serializer(), String(plain, Charsets.UTF_8))
        } catch (ignored: IllegalArgumentException) {
            // Opened, but not a request this app writes.
            null
        }
    }

    private fun loaded(): QueueFile =
        queue ?: disk.read().also {
            queue = it
            mutableItems.value = it.items
        }

    /** Waits, under [lock], while an item [waitFor] matches is on its way to the server: no other starts meanwhile ([take]). */
    private fun awaitLanding(waitFor: (QueuedItem) -> Boolean) {
        var left = TimeUnit.SECONDS.toNanos(WIRE_SECONDS)
        waiting++
        try {
            while (loaded().items.any { it.id == onTheWire && waitFor(it) }) {
                if (left <= 0) throw IOException("An upload is still on its way to the server")
                left = landing.awaitNanos(left)
            }
        } finally {
            waiting--
        }
    }

    private companion object {
        /** Longer than a request takes to try every host of the server: 20 seconds each (WorkshopTls). */
        const val WIRE_SECONDS = 120L

        val json = Json { ignoreUnknownKeys = true }

        /**
         * The associated data an item's request is sealed with: everything about it that never
         * changes and decides where it goes, so that none of it can be changed unseen.
         */
        fun slot(
            id: String,
            owner: String,
            group: String?,
            kind: String,
        ): String = "upload:" + json.encodeToString(ListSerializer(String.serializer()), listOf(id, owner, group.orEmpty(), kind))
    }
}

/**
 * Deletes the key as far as the Keystore lets it: what it sealed went all the same, and a key that
 * stays seals the next item, if it still can.
 */
@Suppress("TooGenericExceptionCaught")
private fun SecretCipher.deleteKeyQuietly() {
    try {
        deleteKey()
    } catch (ignored: GeneralSecurityException) {
        // It stays.
    } catch (ignored: RuntimeException) {
        // Likewise: a ProviderException, or the NullPointerException of a restarting keystore daemon.
    }
}
