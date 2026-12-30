package ru.motoservice.crm.pairing

import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith
import ru.motoservice.crm.server.PairingResult
import ru.motoservice.crm.server.ServerConnection
import ru.motoservice.crm.server.pair
import java.net.InetAddress
import javax.net.ssl.SSLException
import javax.net.ssl.X509TrustManager

/**
 * PinnedTlsTest's checks, on Android's own certificate validation rather than the JVM's: the app
 * pins the CA the pairing code names and refuses a server whose certificate doesn't chain to it.
 *
 * The server is reached by a name with a dot, which the client resolves to 127.0.0.1, rather than by
 * the address as in PinnedTlsTest: a client sends no SNI for an IP address, nor on Android 8.0 for a
 * name without a dot such as localhost. Android 8.0 then reports the requested server names as null
 * rather than none, and MockWebServer, which reads them, crashes the test process.
 */
@RunWith(AndroidJUnit4::class)
class PinnedTlsDeviceTest {
    private val loopback = InetAddress.getByName("127.0.0.1")
    private val workshopCa = ca("Workshop CA")
    private val otherCa = ca("Another CA")
    private val servers = mutableListOf<MockWebServer>()

    /** The app's client, with every name resolved to this phone. */
    private val clientFor: (X509TrustManager) -> OkHttpClient = { trust ->
        WorkshopTls
            .client(trust)
            .newBuilder()
            .dns { listOf(loopback) }
            .build()
    }

    @After
    fun stop() {
        servers.forEach(MockWebServer::close)
    }

    @Test
    fun pairsWithTheCaTheCodeNames() {
        val port = serve(workshopCa)

        val result = runBlocking { pair(link(workshopCa, port), clientFor) } as PairingResult.Paired

        assertArrayEquals(workshopCa.certificate.encoded, result.server.caCertificateDer)
    }

    @Test
    fun refusesAServerWithAnotherCa() {
        val port = serve(otherCa)

        assertEquals(PairingResult.WrongCertificate, runBlocking { pair(link(workshopCa, port), clientFor) })
    }

    @Test
    fun oncePairedTrustsNoOtherCa() {
        val port = serve(otherCa)
        val paired = PairedServer(workshopCa.certificate.encoded, port, listOf(HOST))

        assertThrows(SSLException::class.java) { runBlocking { ServerConnection(paired, clientFor).call { it.getMeta() } } }
    }

    private fun ca(name: String) =
        HeldCertificate
            .Builder()
            .certificateAuthority(0)
            .commonName(name)
            .build()

    /** Serves meta over HTTPS with a certificate from CA, sent with CA after it; returns the port. */
    private fun serve(ca: HeldCertificate): Int {
        val leaf =
            HeldCertificate
                .Builder()
                .signedBy(ca)
                .addSubjectAlternativeName(HOST)
                .build()
        val server = MockWebServer().also(servers::add)
        server.useHttps(
            HandshakeCertificates
                .Builder()
                .heldCertificate(leaf, ca.certificate)
                .build()
                .sslSocketFactory(),
        )
        server.enqueue(
            MockResponse
                .Builder()
                .addHeader("Content-Type", "application/json")
                .body("""{"serverVersion":"1.4.0","apiVersion":1,"minAppVersionCode":1,"latestAppVersionCode":null}""")
                .build(),
        )
        server.start(loopback, 0)
        return server.port
    }

    private fun link(
        ca: HeldCertificate,
        port: Int,
    ) = PairingLink(WorkshopTls.sha256Hex(ca.certificate.encoded), port, listOf(HOST), code = null)

    private companion object {
        const val HOST = "workshop.test"
    }
}
