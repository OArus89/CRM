package ru.motoservice.crm.uploads

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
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
import ru.motoservice.crm.account.SecretCipher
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

    /**
     * The Keystore refuses a record moved to another owner, group, kind or id as it refuses one whose
     * key it fails to find: the queue can't tell them apart, so each is a failed try, never a refusal.
     */
    @Test
    fun `a record opens only as its owner's, in its group, of its kind`() {
        val store = UploadStore(directory, FakeCipher())
        val kept = add(store, "a1", ANNA)

        listOf(kept.copy(owner = BORIS), kept.copy(group = "work_order:2"), kept.copy(kind = "vehicle.reading"), kept.copy(id = "a2"))
            .forEach { moved -> assertThrows("$moved", GeneralSecurityException::class.java) { store.open(moved) } }
        assertEquals(REQUEST, store.open(kept.copy(state = UploadState.STUCK, attempts = 10)))
    }

    @Test
    fun `a record this app didn't write is unreadable, as when it isn't Base64, or opens as no request`() {
        val kept = add(UploadStore(directory, FakeCipher()), "a1", ANNA)
        val notRequests =
            object : SecretCipher by FakeCipher() {
                override fun open(
                    sealed: ByteArray,
                    slot: String,
                ) = """{"not":"a request"}""".toByteArray()
            }
        val store = UploadStore(directory, notRequests)

        assertNull(store.open(kept.copy(sealed = "not base64!")))
        assertNull(store.open(kept))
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
    fun `a file that isn't a queue is set aside, never deleted, and the queue starts empty`() {
        val aside = File(directory, "queue.json.unreadable")
        listOf("{not a queue", "[]", """{"format":"first"}""", """{"format":1,"items":"none"}""").forEach { text ->
            file.writeText(text)

            val store = UploadStore(directory, FakeCipher())

            assertEquals(text, QueueFile(), store.read())
            assertEquals(text, text, aside.readText())
            add(store, "a1", ANNA)
            assertEquals(text, 1, UploadStore(directory, FakeCipher()).read().items.size)
            store.change { it.withoutItem("a1") to Unit }
        }
        // It goes with the queue, when the phone is unpaired.
        UploadStore(directory, FakeCipher()).dropAll()
        assertFalse(aside.exists())
    }

    @Test
    fun `a queue a newer app wrote is refused, and stays as it was until the phone is unpaired`() {
        val newer = """{"format":${QueueFile.FORMAT + 1},"nextSeq":3,"items":[],"added":"later"}"""
        file.writeText(newer)
        val store = UploadStore(directory, FakeCipher())

        assertThrows(NewerQueueException::class.java) { store.read() }
        assertThrows(IOException::class.java) { add(store, "a1", ANNA) }

        assertEquals(newer, file.readText())
        assertEquals(0, store.dropAll())
        assertFalse(file.exists())
    }

    /** No format older than this one yet: a step that renames a field stands for the first one that comes. */
    @Test
    fun `a queue of an older format is upgraded as it is read, and every older format has its step`() {
        val store = UploadStore(directory, FakeCipher())
        val kept = add(store, "a1", ANNA)
        val written = Json.parseToJsonElement(file.readText()).jsonObject
        val older = JsonObject(written - "items" + ("entries" to written.getValue("items"))).toString()
        val upgrades = mapOf(1 to { old: JsonObject -> JsonObject(old - "entries" + ("items" to old.getValue("entries"))) })

        assertEquals(listOf(kept), decodeQueue(older, upgrades, current = 2)?.items)
        assertEquals(2, decodeQueue(older, upgrades, current = 2)?.format)
        // Without its step, or a file its step can't read, it isn't a queue: set aside, never read as empty.
        assertNull(decodeQueue(older, emptyMap(), current = 2))
        assertNull(decodeQueue(written.toString(), upgrades, current = 2))
        assertEquals((1 until QueueFile.FORMAT).toSet(), QUEUE_UPGRADES.keys)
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

    /**
     * Whatever the Keystore throws opening a record is a failure that may pass, never a refusal: a key
     * that reads as gone may be one (#151), and runtime errors never crash the app.
     */
    @Test
    fun `whatever the Keystore throws opening a record, the record stays, and opens once the Keystore does`() {
        val cipher = FakeCipher()
        val store = UploadStore(directory, cipher)
        val kept = add(store, "a1", ANNA)

        cipher.lostKey = true
        assertThrows(GeneralSecurityException::class.java) { store.open(kept) }
        cipher.lostKey = false
        assertEquals(REQUEST, store.open(kept))

        listOf(
            ProviderException("The Keystore is busy"),
            NullPointerException("The keystore daemon is restarting"),
            // keystore2's, an IllegalArgumentException.
            IllegalThreadStateException("Keystore operation failed"),
        ).forEach { error ->
            cipher.failure = { error }
            cipher.onOpen = { slot ->
                cipher.failingOnce += slot
                cipher.onOpen = {}
            }
            assertThrows("$error", GeneralSecurityException::class.java) { store.open(kept) }
            assertEquals("$error", REQUEST, store.open(kept))
        }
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
