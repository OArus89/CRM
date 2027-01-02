package ru.motoservice.crm.uploads

import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import ru.motoservice.crm.account.DeviceSecrets
import ru.motoservice.crm.account.KeystoreCipher
import ru.motoservice.crm.account.SecretSlots
import java.io.File
import java.security.KeyStore
import java.util.UUID

/**
 * The upload queue as the phone keeps it, under a Keystore key of its own (architecture §13): sealed
 * in the app's storage that backups leave out, there after a restart, and gone with its key once
 * dropped. The account forgetting its secrets, which deletes the account's key, leaves it readable.
 */
@RunWith(AndroidJUnit4::class)
class UploadStoreDeviceTest {
    private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext
    private val alias = "test_${UUID.randomUUID()}"
    private val accountAlias = "test_${UUID.randomUUID()}"
    private val directory = File(context.noBackupFilesDir, "test_uploads_${UUID.randomUUID()}")
    private val file = File(directory, "queue.json")

    @After
    fun stop() {
        directory.deleteRecursively()
        keyStore().deleteEntry(alias)
        keyStore().deleteEntry(accountAlias)
    }

    @Test
    fun aRecordSealedByTheKeystoreIsThereAfterARestartAndWhatItSendsNeverReadsInTheFile() {
        val kept = add(UploadStore(directory, KeystoreCipher(alias)))

        val restarted = UploadStore(directory, KeystoreCipher(alias))

        assertEquals(listOf(kept), restarted.read().items)
        assertEquals(REQUEST, restarted.open(kept))
        val text = file.readText()
        for (secret in listOf(COMMENT, KEY, LABEL, "work-orders")) assertFalse(secret, secret in text)
    }

    @Test
    fun theAccountForgettingItsSecretsLeavesTheQueueReadable() {
        val kept = add(UploadStore(directory, KeystoreCipher(alias)))
        val secrets = DeviceSecrets(MemorySlots(), KeystoreCipher(accountAlias))
        secrets.saveCredential("device-credential-1")

        secrets.forgetAll()

        assertFalse(keyStore().containsAlias(accountAlias))
        assertTrue(keyStore().containsAlias(alias))
        assertEquals(REQUEST, UploadStore(directory, KeystoreCipher(alias)).open(kept))
    }

    @Test
    fun droppingTheQueueDeletesItsFileAndItsKeyAndTheNextRecordIsSealedWithANewOne() {
        val store = UploadStore(directory, KeystoreCipher(alias))
        add(store)
        assertTrue(keyStore().containsAlias(alias))

        assertEquals(1, store.dropAll())

        assertFalse(file.exists())
        assertFalse(keyStore().containsAlias(alias))
        val next = add(store)
        assertEquals(REQUEST, UploadStore(directory, KeystoreCipher(alias)).open(next))
    }

    private fun add(store: UploadStore): QueuedItem {
        val id = UUID.randomUUID().toString()
        val sealed = store.seal(id, OWNER, GROUP, KIND, REQUEST)
        return store.change { queue ->
            val item = QueuedItem(id, OWNER, GROUP, KIND, queue.nextSeq, sealed = sealed)
            queue.copy(nextSeq = queue.nextSeq + 1, items = queue.items + item) to item
        }
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    /** The account's slots in memory: the test is about the keys. */
    private class MemorySlots : SecretSlots {
        private val values = mutableMapOf<String, String>()

        override fun read(slot: String): String? = values[slot]

        override fun write(
            slot: String,
            value: String?,
        ) {
            if (value == null) values.remove(slot) else values[slot] = value
        }

        override fun clear() = values.clear()
    }

    private companion object {
        const val OWNER = "u1"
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
