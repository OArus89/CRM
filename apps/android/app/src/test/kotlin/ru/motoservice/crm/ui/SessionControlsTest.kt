package ru.motoservice.crm.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Before
import org.junit.Test
import ru.motoservice.crm.R
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.account.DeviceSecrets
import ru.motoservice.crm.account.FakeCipher
import ru.motoservice.crm.account.MemoryNotices
import ru.motoservice.crm.account.MemoryServers
import ru.motoservice.crm.account.MemorySlots
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.uploads.FakeScheduler
import ru.motoservice.crm.uploads.UploadSessions
import ru.motoservice.crm.uploads.UploadStore
import java.nio.file.Files

/** Reading the phone's secrets again from Home, after the Keystore failed to open them at the start (#69). */
class SessionControlsTest {
    private val slots = MemorySlots()
    private val cipher = FakeCipher()
    private val secrets = DeviceSecrets(slots, cipher)
    private val servers = MemoryServers()
    private val directory = Files.createTempDirectory("uploads").toFile()
    private val store = UploadStore(directory, FakeCipher())
    private val account =
        Account(servers, secrets, wipeCache = {}, dropUploads = store::dropAll, notices = MemoryNotices(), io = Dispatchers.Unconfined)
    private val read = mutableListOf<PairedServer>()
    private val session =
        SessionControls(
            CoroutineScope(Dispatchers.Unconfined),
            account,
            connection = { null },
            uploads = UploadSessions(store, account, FakeScheduler()),
            onSecretsRead = { read += it },
        )
    private val server = PairedServer(byteArrayOf(1, 2, 3), 8443, listOf("192.168.1.10"))

    /** What the session showed as each open began, while the Keystore worked. */
    private val whileReading = mutableListOf<SessionState>()

    @Before
    fun start() {
        servers.server = server
        secrets.saveCredential("device-credential-1")
        secrets.saveSession("session-token-1", "u1")
        cipher.failingOnce += "device_credential"
        runBlocking { account.load() }
        assertEquals(AccountState.SecretsUnavailable, account.state.value)
        cipher.onOpen = { whileReading += session.state.value }
    }

    @After
    fun stop() {
        directory.deleteRecursively()
    }

    @Test
    fun `once the Keystore works again, a retry signs the phone in, and it connects to its server`() {
        session.readSecretsAgain()

        assertEquals(setOf(SessionState(working = true)), whileReading.toSet())
        assertEquals(SessionState(), session.state.value)
        assertEquals(AccountState.SignedIn(user = null, userId = "u1"), account.state.value)
        assertSame(server, read.single())
        // Read, they have nothing more to give.
        session.readSecretsAgain()
        assertEquals(1, read.size)
    }

    @Test
    fun `while the Keystore still fails, a retry works meanwhile, then says so, keeps the secrets and connects nowhere`() {
        val stored = slots.values.toMap()
        cipher.failingOnce += "device_credential"

        session.readSecretsAgain()

        assertEquals(listOf(SessionState(working = true)), whileReading)
        assertEquals(SessionState(notice = Notice.Text(R.string.account_secrets_not_read)), session.state.value)
        assertEquals(AccountState.SecretsUnavailable, account.state.value)
        assertEquals(stored, slots.values)
        assertEquals(emptyList<PairedServer>(), read)
    }

    @Test
    fun `reading again as the app comes back shows nothing while it fails, and once it works what a retry said goes`() {
        cipher.failingOnce += "device_credential"
        session.readSecretsAgain()
        val failed = session.state.value
        assertEquals(SessionState(notice = Notice.Text(R.string.account_secrets_not_read)), failed)
        whileReading.clear()

        cipher.failingOnce += "device_credential"
        session.readSecretsAgain(quietly = true)
        assertEquals(listOf(failed), whileReading)
        assertEquals(failed, session.state.value)

        session.readSecretsAgain(quietly = true)
        assertEquals(SessionState(), session.state.value)
        assertEquals(AccountState.SignedIn(user = null, userId = "u1"), account.state.value)
        assertSame(server, read.single())
    }
}
