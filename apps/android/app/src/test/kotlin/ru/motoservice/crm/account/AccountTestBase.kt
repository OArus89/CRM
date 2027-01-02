package ru.motoservice.crm.account

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import ru.motoservice.crm.pairing.PairedServer
import java.io.IOException

/**
 * What the account's tests share: a phone's account against a mock server, with its secrets, its
 * server, what it has yet to say and its upload queue in memory.
 */
open class AccountTestBase {
    protected val mock = MockWebServer()
    protected val server = MockServer(mock)
    protected val slots = MemorySlots()
    protected val cipher = FakeCipher()
    protected val secrets = DeviceSecrets(slots, cipher)
    protected val servers = MemoryServers()
    protected var cacheWipes = 0

    // The upload queue, as the account sees it: how many records it holds, how often it was dropped,
    // and whether dropping it fails.
    protected var queued = 0
    protected var queueDrops = 0
    protected var dropFails = false
    protected val notices = MemoryNotices()
    protected val account = newAccount()
    protected val paired =
        PairedServer(
            HeldCertificate
                .Builder()
                .certificateAuthority(0)
                .build()
                .certificate.encoded,
            8443,
            listOf("192.168.1.10"),
        )

    @Before
    fun start() {
        mock.start()
    }

    @After
    fun stop() {
        mock.close()
    }

    protected fun newAccount() =
        Account(
            servers,
            secrets,
            wipeCache = { cacheWipes++ },
            dropUploads = {
                if (dropFails) throw IOException("The disk is full")
                queueDrops++
                queued.also { queued = 0 }
            },
            notices = notices,
            io = Dispatchers.Unconfined,
        )

    /** What Android's Keystore throws while its daemon restarts and the daemon's binder is null. */
    protected fun daemonRestarting() =
        NullPointerException(
            "Attempt to invoke interface method 'android.os.IBinder android.os.IInterface.asBinder()' on a null object reference",
        )

    protected fun pair() {
        answer(200, PAIRED)
        assertEquals(AccountOutcome.Done, runBlocking { account.pair(server, paired, "ABCD-EFGH", "Pixel 7") })
        mock.takeRequest()
    }

    protected fun signIn() {
        pair()
        answer(200, SIGNED_IN)
        assertEquals(AccountOutcome.Done, runBlocking { account.signIn(server, "anna", "secret") })
        mock.takeRequest()
    }

    protected fun assertNothingKept() {
        assertNull(secrets.credential)
        assertNull(secrets.sessionToken)
        assertNull(servers.server)
    }

    protected fun answer(
        code: Int,
        body: String,
        retryAfter: String? = null,
    ) {
        val response =
            MockResponse
                .Builder()
                .code(code)
                .addHeader("Content-Type", "application/json")
                .body(body)
        if (retryAfter != null) response.addHeader("Retry-After", retryAfter)
        mock.enqueue(response.build())
    }

    protected fun error(code: String) = """{"error":{"code":"$code","message":"Refused"}}"""

    companion object {
        const val CREDENTIAL = "device-credential-1"
        const val TOKEN = "session-token-1"
        const val PAIRED =
            """{"device":{"id":"d1","kind":"phone","name":"Pixel 7","pairedAt":1,"lastSeenAt":null,""" +
                """"revokedAt":null,"version":1,"current":false},"credential":"$CREDENTIAL"}"""
        const val USER = """"user":{"id":"u1","login":"anna","displayName":"Anna Petrova"},"permissions":["scan.resolve"]"""
        const val SIGNED_IN = """{$USER,"expiresAt":2,"token":"$TOKEN"}"""
        const val SESSION = """{$USER,"expiresAt":2}"""
    }
}
