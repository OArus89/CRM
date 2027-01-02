package ru.motoservice.crm.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Before
import org.junit.Test
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.account.DeviceSecrets
import ru.motoservice.crm.account.FakeCipher
import ru.motoservice.crm.account.MemoryServers
import ru.motoservice.crm.account.MemorySlots
import ru.motoservice.crm.pairing.PairedServer

/** Reading the phone's secrets again from Home, after the Keystore failed to open them at the start (#69). */
class SessionControlsTest {
    private val slots = MemorySlots()
    private val cipher = FakeCipher()
    private val secrets = DeviceSecrets(slots, cipher)
    private val servers = MemoryServers()
    private val account = Account(servers, secrets, wipeCache = {}, io = Dispatchers.Unconfined)
    private val read = mutableListOf<PairedServer>()
    private val session =
        SessionControls(CoroutineScope(Dispatchers.Unconfined), account, connection = { null }, onSecretsRead = { read += it })
    private val server = PairedServer(byteArrayOf(1, 2, 3), 8443, listOf("192.168.1.10"))

    @Before
    fun start() {
        servers.server = server
        secrets.saveCredential("device-credential-1")
        secrets.saveSessionToken("session-token-1")
        cipher.failingOnce += "device_credential"
        runBlocking { account.load() }
        assertEquals(AccountState.SecretsUnavailable, account.state.value)
    }

    @Test
    fun `once the Keystore works again, reading the secrets again signs the phone in, and it connects to its server`() {
        session.readSecretsAgain()

        assertEquals(AccountState.SignedIn(user = null), account.state.value)
        assertSame(server, read.single())
        // Read, they have nothing more to give.
        session.readSecretsAgain()
        assertEquals(1, read.size)
    }

    @Test
    fun `while the Keystore still fails, reading the secrets again keeps them all, and connects nowhere`() {
        val stored = slots.values.toMap()
        cipher.failingOnce += "device_credential"

        session.readSecretsAgain()

        assertEquals(AccountState.SecretsUnavailable, account.state.value)
        assertEquals(stored, slots.values)
        assertEquals(emptyList<PairedServer>(), read)
    }
}
