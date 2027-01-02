package ru.motoservice.crm.uploads

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import ru.motoservice.crm.account.LostKeyException
import ru.motoservice.crm.account.SecretCipher
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.GeneralSecurityException
import java.util.Base64
import javax.crypto.AEADBadTagException

/**
 * The alias of the Keystore key that seals the upload queue, and nothing else. It is the queue's own:
 * the account's key ([ru.motoservice.crm.account.ACCOUNT_KEY_ALIAS]) goes whenever the phone forgets
 * its secrets, and this one only with the queue ([UploadStore.dropAll]).
 */
const val UPLOAD_KEY_ALIAS = "upload_queue"

/**
 * The upload queue as the phone keeps it (architecture §13): one file in [directory], in the app's
 * private storage that backups leave out, written whole for each change, to a file beside it first,
 * which then takes its place, so that the queue is always the one before a change or the one after.
 *
 * What each item sends, its Idempotency-Key and its label are sealed by [cipher], a Keystore key of
 * the queue's own ([UPLOAD_KEY_ALIAS]) as the device credential's is, and open only for that item,
 * its owner, group and kind. Whose an item is and where it stands are in the clear, so that the queue
 * can be ordered and counted unopened. A runtime error from the Keystore goes no further than here,
 * as in [ru.motoservice.crm.account.DeviceSecrets], so it never crashes the app.
 *
 * It outlives a session, and goes with the pairing ([dropAll]). Its calls block: make them off the
 * main thread. One store per file: the app keeps one, in [ru.motoservice.crm.AppGraph].
 */
class UploadStore(
    private val directory: File,
    private val cipher: SecretCipher,
) {
    private val file = File(directory, FILE)
    private val next = File(directory, "$FILE.next")
    private val lock = Any()
    private var queue: QueueFile? = null
    private val mutableItems = MutableStateFlow<List<QueuedItem>>(emptyList())

    /** Every user's items, as last read or kept: empty until the queue is first read. */
    val items: StateFlow<List<QueuedItem>> = mutableItems.asStateFlow()

    /**
     * The queue as the phone keeps it.
     *
     * @throws IOException when the phone can't read it.
     */
    fun read(): QueueFile = synchronized(lock) { loaded() }

    /**
     * Changes the queue by [change], which returns it changed and what to answer, and keeps it before
     * it returns. When the phone can't keep it, the queue stays as it was.
     *
     * @throws IOException when the phone can't read or keep it.
     */
    fun <R> change(change: (QueueFile) -> Pair<QueueFile, R>): R =
        synchronized(lock) {
            val current = loaded()
            val (changed, answer) = change(current)
            if (changed != current) {
                write(changed)
                queue = changed
                mutableItems.value = changed.items
            }
            answer
        }

    /**
     * Forgets every user's items, and all the queue kept about them, as when the phone is unpaired.
     * The key goes too, as far as the Keystore lets it, as the account's goes with what it sealed: the
     * next item is sealed with a new one, even when the old one no longer works at all (#69). Returns
     * how many items it held.
     *
     * @throws IOException when the phone can't delete them: they stay, and so does the key.
     */
    fun dropAll(): Int =
        synchronized(lock) {
            val held =
                try {
                    loaded().items.size
                } catch (ignored: IOException) {
                    // Unreadable, and deleted all the same.
                    0
                }
            erase()
            queue = QueueFile()
            mutableItems.value = emptyList()
            deleteKey()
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
     * What [item] sends, or null when it will never open: changed, moved to another owner, group or
     * kind, or sealed with a key the phone no longer has.
     *
     * @throws GeneralSecurityException when the Keystore fails otherwise, which may pass: a runtime
     *   error too, such as a [java.security.ProviderException].
     */
    @Suppress("TooGenericExceptionCaught")
    fun open(item: QueuedItem): QueuedRequest? =
        try {
            val plain = cipher.open(Base64.getDecoder().decode(item.sealed), slot(item.id, item.owner, item.group, item.kind))
            json.decodeFromString(QueuedRequest.serializer(), String(plain, Charsets.UTF_8))
        } catch (ignored: AEADBadTagException) {
            null
        } catch (ignored: LostKeyException) {
            null
        } catch (ignored: IllegalArgumentException) {
            // Not Base64, or opened but not a request this app writes.
            null
        } catch (error: RuntimeException) {
            // A ProviderException, or the NullPointerException of a restarting keystore daemon: it may pass.
            throw GeneralSecurityException("The Keystore failed to open an upload", error)
        }

    private fun loaded(): QueueFile =
        queue ?: readFile().also {
            queue = it
            mutableItems.value = it.items
        }

    private fun readFile(): QueueFile {
        if (!file.isFile) return QueueFile()
        val text = file.readText(Charsets.UTF_8)
        return try {
            json.decodeFromString(QueueFile.serializer(), text).takeIf { it.format == QueueFile.FORMAT } ?: QueueFile()
        } catch (ignored: IllegalArgumentException) {
            // Not a queue this app wrote: nothing in it can be sent, and the next change replaces it.
            QueueFile()
        }
    }

    private fun write(changed: QueueFile) {
        if (changed.items.isEmpty() && changed.owners.isEmpty()) return erase()
        if (!directory.isDirectory && !directory.mkdirs()) throw IOException("The phone couldn't make a place for the upload queue")
        FileOutputStream(next).use { out ->
            out.write(json.encodeToString(QueueFile.serializer(), changed).toByteArray(Charsets.UTF_8))
            out.fd.sync()
        }
        // A rename within a directory: the file is the old queue or the new one, never half of either.
        Files.move(next.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE)
    }

    @Suppress("TooGenericExceptionCaught")
    private fun deleteKey() {
        try {
            cipher.deleteKey()
        } catch (ignored: GeneralSecurityException) {
            // The items went all the same; a key that stays seals the next one, if it still can.
        } catch (ignored: RuntimeException) {
            // Likewise: a ProviderException, or the NullPointerException of a restarting keystore daemon.
        }
    }

    private fun erase() {
        next.delete()
        if (file.exists() && !file.delete()) throw IOException("The phone couldn't delete the upload queue")
    }

    private companion object {
        const val FILE = "queue.json"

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
