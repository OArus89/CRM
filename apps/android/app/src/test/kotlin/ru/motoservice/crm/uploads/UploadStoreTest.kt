package ru.motoservice.crm.uploads

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import ru.motoservice.crm.account.ACCOUNT_KEY_ALIAS
import ru.motoservice.crm.account.FakeCipher
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.security.GeneralSecurityException
import java.security.ProviderException

/** How the phone keeps the upload queue: sealed, in one file, whole or not at all (architecture §13). */
class UploadStoreTest {
    private val directory = Files.createTempDirectory("uploads").toFile()
    private val file = File(directory, "queue.json")

    @After
    fun clean() {
        directory.deleteRecursively()
    }

    @Test
    fun `a kept queue is there after a restart, and what it sends is sealed`() {
        val store = UploadStore(directory, FakeCipher())
        val kept = add(store, "a1", ANNA)

        val restarted = UploadStore(directory, FakeCipher())

        assertEquals(listOf(kept), restarted.read().items)
        assertEquals(REQUEST, restarted.open(kept))
        val text = file.readText()
        assertFalse(text, listOf(COMMENT, KEY, LABEL, "work-orders").any { it in text })
        assertTrue(text, ANNA in text)
    }

    @Test
    fun `a record opens only as its owner's, in its group, of its kind`() {
        val store = UploadStore(directory, FakeCipher())
        val kept = add(store, "a1", ANNA)

        assertNull(store.open(kept.copy(owner = BORIS)))
        assertNull(store.open(kept.copy(group = "work_order:2")))
        assertNull(store.open(kept.copy(kind = "vehicle.reading")))
        assertNull(store.open(kept.copy(id = "a2")))
        assertNull(store.open(kept.copy(sealed = "not base64!")))
        assertEquals(REQUEST, store.open(kept.copy(state = UploadState.STUCK, attempts = 10)))
    }

    @Test
    fun `a queue the phone can't keep stays as it was`() {
        val store = UploadStore(directory, FakeCipher())
        val kept = add(store, "a1", ANNA)
        // Where the next queue is written first, a directory: the write fails.
        File(directory, "queue.json.next").mkdir()

        assertThrows(IOException::class.java) { add(store, "a2", ANNA) }

        assertEquals(listOf(kept), store.read().items)
        assertEquals(listOf(kept), store.items.value)
        assertEquals(listOf(kept), UploadStore(directory, FakeCipher()).read().items)
    }

    @Test
    fun `a file the app didn't write reads as an empty queue, which the next change replaces`() {
        file.writeText("{not a queue")

        val store = UploadStore(directory, FakeCipher())

        assertEquals(QueueFile(), store.read())
        add(store, "a1", ANNA)
        assertEquals(1, UploadStore(directory, FakeCipher()).read().items.size)
    }

    @Test
    fun `dropping forgets every user's records, says how many, and leaves no file`() {
        val store = UploadStore(directory, FakeCipher())
        add(store, "a1", ANNA)
        add(store, "b1", BORIS)

        assertEquals(2, store.dropAll())

        assertFalse(file.exists())
        assertEquals(emptyList<QueuedItem>(), store.items.value)
        assertEquals(0, store.dropAll())
    }

    @Test
    fun `a record whose key is gone never opens, and one the Keystore fails to open for a moment opens the next time`() {
        val cipher = FakeCipher()
        val store = UploadStore(directory, cipher)
        val kept = add(store, "a1", ANNA)

        cipher.lostKey = true
        assertNull(store.open(kept))

        cipher.lostKey = false
        // A runtime error, as from a keystore daemon that restarts: a failure that may pass, not a crash.
        cipher.failure = { NullPointerException("The keystore daemon is restarting") }
        cipher.onOpen = { slot ->
            cipher.failingOnce += slot
            cipher.onOpen = {}
        }
        assertThrows(GeneralSecurityException::class.java) { store.open(kept) }
        assertEquals(REQUEST, store.open(kept))
    }

    /**
     * Dropped, the queue takes its key with it, as the account's secrets do theirs (#69): a key the
     * Keystore can no longer use at all gives way to a new one, and a key it fails to delete stops nothing.
     */
    @Test
    fun `dropping the queue deletes its key, and the next records are sealed with a new one`() {
        val cipher = FakeCipher()
        val store = UploadStore(directory, cipher)
        add(store, "a1", ANNA)
        cipher.brokenKey = true
        assertThrows(GeneralSecurityException::class.java) { add(store, "a2", ANNA) }

        cipher.deleteFailure = { ProviderException("The Keystore is busy") }
        assertEquals(1, store.dropAll())
        assertFalse(file.exists())
        assertEquals(0, cipher.keyDeletions)

        cipher.deleteFailure = null
        store.dropAll()
        assertEquals(1, cipher.keyDeletions)
        assertEquals(REQUEST, store.open(add(store, "a3", ANNA)))
    }

    @Test
    fun `the queue's key is its own, which the account never deletes with its secrets`() {
        assertNotEquals(ACCOUNT_KEY_ALIAS, UPLOAD_KEY_ALIAS)
    }

    @Test
    fun `an empty queue leaves no file behind`() {
        val store = UploadStore(directory, FakeCipher())
        add(store, "a1", ANNA)

        store.change { it.withoutItem("a1") to Unit }

        assertFalse(file.exists())
        assertEquals(QueueFile(nextSeq = 2), store.read())
    }

    private fun add(
        store: UploadStore,
        id: String,
        owner: String,
    ): QueuedItem {
        val sealed = store.seal(id, owner, GROUP, KIND, REQUEST)
        return store.change { queue ->
            val item = QueuedItem(id, owner, GROUP, KIND, queue.nextSeq, sealed = sealed)
            queue.copy(nextSeq = queue.nextSeq + 1, items = queue.items + item) to item
        }
    }

    private companion object {
        const val GROUP = "work_order:1"
        const val KIND = "work_order.comment"
        const val COMMENT = "Synthetic comment"
        const val KEY = "5d0f7e1c-key"
        const val LABEL = "Synthetic label"
        val REQUEST =
            QueuedRequest(
                method = "POST",
                path = listOf("api", "v1", "work-orders", "wo1", "comments"),
                body = buildJsonObject { put("text", JsonPrimitive(COMMENT)) },
                idempotencyKey = KEY,
                label = LABEL,
            )
    }
}
