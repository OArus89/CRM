package ru.motoservice.crm.pairing

import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import ru.motoservice.crm.server.PairingResult
import ru.motoservice.crm.server.ServerConnection
import ru.motoservice.crm.server.pair
import java.net.InetAddress
import javax.net.ssl.SSLException

/**
 * Pairing pins the CA the pairing QR code names, and the app then trusts nothing else (CLAUDE.md,
 * Testing: the app refuses a server whose certificate doesn't chain to the pinned CA). The same
 * checks run on an emulator, against Android's own certificate validation (PinnedTlsDeviceTest).
 */
class PinnedTlsTest {
    private val loopback = InetAddress.getByName("127.0.0.1")
    private val workshopCa = ca("Workshop CA")
    private val otherCa = ca("Another CA")
    private val server = MockWebServer()

    @After
    fun stop() {
        server.close()
    }

    @Test
    fun `pairs with a server whose chain leads to the CA the code names, and pins that CA`() {
        serve(leafSignedBy(workshopCa), workshopCa)

        val result = runBlocking { pair(link(workshopCa)) } as PairingResult.Paired

        assertArrayEquals(workshopCa.certificate.encoded, result.server.caCertificateDer)
        assertEquals("1.4.0", result.meta.serverVersion)
        assertEquals(listOf("127.0.0.1"), result.server.hosts)
    }

    @Test
    fun `tries the next host when one doesn't answer, and prefers the one that did`() {
        serve(leafSignedBy(workshopCa), workshopCa)

        val result = runBlocking { pair(link(workshopCa, hosts = listOf("127.0.0.2", "127.0.0.1"))) }

        assertEquals(listOf("127.0.0.1", "127.0.0.2"), (result as PairingResult.Paired).server.hosts)
    }

    @Test
    fun `refuses a server whose chain leads to another CA`() {
        serve(leafSignedBy(otherCa), otherCa)

        assertEquals(PairingResult.WrongCertificate, runBlocking { pair(link(workshopCa)) })
    }

    @Test
    fun `refuses a chain that leaves the CA out`() {
        serve(leafSignedBy(workshopCa), chainCa = null)

        assertEquals(PairingResult.WrongCertificate, runBlocking { pair(link(workshopCa)) })
    }

    @Test
    fun `refuses a certificate made out to another host, even from the right CA`() {
        serve(leafSignedBy(workshopCa, host = "other.local"), workshopCa)

        assertEquals(PairingResult.WrongCertificate, runBlocking { pair(link(workshopCa)) })
    }

    @Test
    fun `says when no host answers`() {
        assertEquals(PairingResult.Unreachable, runBlocking { pair(link(workshopCa, hosts = listOf("127.0.0.2"))) })
    }

    @Test
    fun `once paired, talks to the server and to no one with another CA`() {
        serve(leafSignedBy(workshopCa), workshopCa)
        val paired = (runBlocking { pair(link(workshopCa)) } as PairingResult.Paired).server
        server.close()

        val impostor = MockWebServer()
        try {
            impostor.useHttps(handshake(leafSignedBy(otherCa), otherCa).sslSocketFactory())
            impostor.start(loopback, 0)
            val connection = ServerConnection(PairedServer(paired.caCertificateDer, impostor.port, paired.hosts))

            assertThrows(SSLException::class.java) { runBlocking { connection.call { it.getMeta() } } }
            assertTrue(impostor.requestCount == 0)
        } finally {
            impostor.close()
        }
    }

    private fun ca(name: String): HeldCertificate =
        HeldCertificate
            .Builder()
            .certificateAuthority(0)
            .commonName(name)
            .build()

    private fun leafSignedBy(
        ca: HeldCertificate,
        host: String = "127.0.0.1",
    ): HeldCertificate =
        HeldCertificate
            .Builder()
            .signedBy(ca)
            .addSubjectAlternativeName(host)
            .build()

    private fun handshake(
        leaf: HeldCertificate,
        chainCa: HeldCertificate?,
    ): HandshakeCertificates =
        HandshakeCertificates
            .Builder()
            .heldCertificate(leaf, *listOfNotNull(chainCa?.certificate).toTypedArray())
            .build()

    /** Serves meta over HTTPS with LEAF, sending CHAIN_CA after it as the server does. */
    private fun serve(
        leaf: HeldCertificate,
        chainCa: HeldCertificate?,
    ) {
        server.useHttps(handshake(leaf, chainCa).sslSocketFactory())
        server.enqueue(
            MockResponse
                .Builder()
                .addHeader("Content-Type", "application/json")
                .body("""{"serverVersion":"1.4.0","apiVersion":1,"minAppVersionCode":1,"latestAppVersionCode":null}""")
                .build(),
        )
        server.start(loopback, 0)
    }

    private fun link(
        ca: HeldCertificate,
        hosts: List<String> = listOf("127.0.0.1"),
    ): PairingLink =
        PairingLink(
            caFingerprint = WorkshopTls.sha256Hex(ca.certificate.encoded),
            httpsPort = if (server.started) server.port else 1,
            hosts = hosts,
            code = null,
        )
}
