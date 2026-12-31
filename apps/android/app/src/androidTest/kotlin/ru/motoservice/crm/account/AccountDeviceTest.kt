package ru.motoservice.crm.account

import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import ru.motoservice.crm.api.ApiException
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.pairing.PairedServerStore
import ru.motoservice.crm.pairing.WorkshopTls
import ru.motoservice.crm.server.ServerConnection
import java.net.InetAddress
import java.security.KeyStore
import java.util.UUID
import javax.net.ssl.X509TrustManager

/**
 * The phone's account on the phone itself: the credential and the session token sealed by the
 * Keystore in the app's preferences, requests over HTTPS to the pinned CA, and a revocation that
 * leaves nothing behind (architecture §7.4, §13). The server is reached as in PinnedTlsDeviceTest.
 */
@RunWith(AndroidJUnit4::class)
class AccountDeviceTest {
    private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext
    private val loopback = InetAddress.getByName("127.0.0.1")
    private val alias = "test_${UUID.randomUUID()}"
    private val workshopCa =
        HeldCertificate
            .Builder()
            .certificateAuthority(0)
            .commonName("Workshop CA")
            .build()
    private val mock = MockWebServer()
    private var cacheWipes = 0
    private val clientFor: (X509TrustManager) -> OkHttpClient = { trust ->
        WorkshopTls
            .client(trust)
            .newBuilder()
            .dns { listOf(loopback) }
            .build()
    }

    @Before
    fun start() {
        forgetAll()
        val leaf =
            HeldCertificate
                .Builder()
                .signedBy(workshopCa)
                .addSubjectAlternativeName(HOST)
                .build()
        mock.useHttps(
            HandshakeCertificates
                .Builder()
                .heldCertificate(leaf, workshopCa.certificate)
                .build()
                .sslSocketFactory(),
        )
        mock.start(loopback, 0)
    }

    @After
    fun stop() {
        mock.close()
        forgetAll()
        KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(alias)
    }

    @Test
    fun keepsThePairingAndTheSessionSealedAndForgetsThemOnceRevoked() {
        val server = PairedServer(workshopCa.certificate.encoded, mock.port, listOf(HOST))
        val connection = ServerConnection(server, clientFor)
        answer(200, """{"device":$DEVICE,"credential":"$CREDENTIAL"}""")
        answer(200, """{$USER,"expiresAt":2,"token":"$TOKEN"}""")
        answer(401, """{"error":{"code":"DEVICE_NOT_PAIRED","message":"Revoked"}}""")

        val account = newAccount()
        assertEquals(AccountOutcome.Done, runBlocking { account.pair(connection, server, "ABCD-EFGH", "Pixel 7") })
        assertEquals(AccountOutcome.Done, runBlocking { account.signIn(connection, "anna", "secret") })
        val stored =
            context
                .getSharedPreferences(SECRETS, Context.MODE_PRIVATE)
                .all.values
                .joinToString()
        assertFalse(stored, stored.contains(CREDENTIAL) || stored.contains(TOKEN))

        // After a restart, the phone opens what it sealed.
        val restarted = newAccount()
        assertArrayEquals(workshopCa.certificate.encoded, runBlocking { restarted.load() }?.caCertificateDer)
        assertEquals(AccountState.SignedIn(user = null), restarted.state.value)

        val error = assertThrows(ApiException::class.java) { runBlocking { restarted.call(connection) { it.getSession() } } }

        assertEquals(ApiException.DEVICE_NOT_PAIRED, error.code)
        mock.takeRequest()
        mock.takeRequest()
        val revokedRequest = mock.takeRequest()
        assertEquals(CREDENTIAL, revokedRequest.headers[DEVICE_HEADER])
        assertEquals(TOKEN, revokedRequest.headers[SESSION_HEADER])
        assertEquals(AccountState.Unpaired(revoked = true), restarted.state.value)
        assertNull(PairedServerStore(context).load())
        assertEquals(emptyMap<String, Any?>(), context.getSharedPreferences(SECRETS, Context.MODE_PRIVATE).all)
        assertEquals(1, cacheWipes)
        assertNull(runBlocking { newAccount().load() })
    }

    private fun newAccount() =
        Account(
            servers = PairedServerStore(context),
            secrets = DeviceSecrets(PreferenceSlots(context), KeystoreCipher(alias)),
            wipeCache = { cacheWipes++ },
        )

    private fun forgetAll() {
        PairedServerStore(context).clear()
        PreferenceSlots(context).clear()
    }

    private fun answer(
        code: Int,
        body: String,
    ) {
        mock.enqueue(
            MockResponse
                .Builder()
                .code(code)
                .addHeader("Content-Type", "application/json")
                .body(body)
                .build(),
        )
    }

    private companion object {
        const val HOST = "workshop.test"
        const val SECRETS = "device_secrets"
        const val CREDENTIAL = "device-credential-1"
        const val TOKEN = "session-token-1"
        const val DEVICE =
            """{"id":"d1","kind":"phone","name":"Pixel 7","pairedAt":1,"lastSeenAt":null,"revokedAt":null,"version":1,"current":false}"""
        const val USER = """"user":{"id":"u1","login":"anna","displayName":"Anna Petrova"},"permissions":["scan.resolve"]"""
    }
}
