package ru.motoservice.crm.update

import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.pairing.WorkshopTls
import ru.motoservice.crm.server.ServerConnection
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.util.concurrent.TimeUnit
import javax.net.ssl.X509TrustManager

class AppDownloadTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val server = MockWebServer()
    private val client = OkHttpClient()

    /** Large enough for several progress reports. */
    private val apk = ByteArray(300_000) { (it % 251).toByte() }
    private val sha256 = WorkshopTls.sha256Hex(apk)
    private val target by lazy { File(folder.root, "update/motoservice.apk") }

    @After
    fun stop() {
        server.close()
    }

    private fun serveApk(body: ByteArray = apk) {
        server.enqueue(MockResponse.Builder().body(Buffer().write(body)).build())
        server.start()
    }

    private fun downloadFromServer(
        expectedSha256: String = sha256,
        maxBytes: Long = MAX_APP_BYTES,
        onProgress: (Float) -> Unit = {},
    ) = runBlocking { client.download(server.url("/app/motoservice.apk"), expectedSha256, target, maxBytes, onProgress) }

    @Test
    fun `saves the file when its SHA-256 matches, reporting progress up to the end`() {
        serveApk()
        val progress = mutableListOf<Float>()

        downloadFromServer(onProgress = { progress += it })

        assertArrayEquals(apk, target.readBytes())
        assertEquals(1f, progress.last())
        assertTrue("at most once a percent: ${progress.size}", progress.size in 2..101)
        assertEquals("/app/motoservice.apk", server.takeRequest().url.encodedPath)
    }

    @Test
    fun `refuses a file with another SHA-256, and leaves nothing behind`() {
        serveApk(apk.copyOf().also { it[0] = 1 })

        assertThrows(AppMismatchException::class.java) { downloadFromServer() }
        assertFalse(target.exists())
    }

    @Test
    fun `stops at a body larger than any APK`() {
        serveApk()

        assertThrows(AppMismatchException::class.java) { downloadFromServer(maxBytes = 1_000) }
        assertFalse(target.exists())
    }

    @Test
    fun `says what the server answered in place of the app`() {
        server.enqueue(MockResponse.Builder().code(404).build())
        server.enqueue(MockResponse.Builder().code(429).build())
        server.start()

        assertEquals(404, assertThrows(AppUnavailableException::class.java) { downloadFromServer() }.status)
        assertEquals(429, assertThrows(AppUnavailableException::class.java) { downloadFromServer() }.status)
        assertFalse(target.exists())
    }

    @Test
    fun `tells a file the phone can't write from a network failure`() {
        serveApk()
        val blocked = File(folder.newFile("blocked"), "motoservice.apk")

        val error =
            assertThrows(AppNotSavedException::class.java) {
                runBlocking { client.download(server.url("/app/motoservice.apk"), sha256, blocked) {} }
            }
        assertTrue(error.causes().any { it is IOException })
    }

    @Test
    fun `hands any other failure while saving to the caller, and leaves nothing behind`() {
        serveApk()

        val error = assertThrows(AppNotSavedException::class.java) { downloadFromServer(onProgress = { error("broken") }) }
        assertTrue(error.causes().any { it is IllegalStateException })
        assertFalse(target.exists())
    }

    /** What caused this, under the copies coroutines make of an exception to recover its stack trace. */
    private fun Throwable.causes() = generateSequence(cause) { it.cause }

    @Test
    fun `leaves a network failure an IOException, so that the next address gets a try`() {
        server.start()
        val url = server.url("/app/motoservice.apk")
        server.close()

        assertThrows(IOException::class.java) { runBlocking { client.download(url, sha256, target) {} } }
    }

    @Test
    fun `downloads from the paired server over its pinned TLS, from the address that answers`() {
        val connection = pinnedServer(MockResponse.Builder().body(Buffer().write(apk)).build(), listOf("127.0.0.2", "127.0.0.1"))

        runBlocking { connection.downloadApp(AppOffer("1.4.0-canary.7", 10_400_007, sha256), target) {} }

        assertArrayEquals(apk, target.readBytes())
        assertEquals("127.0.0.1", connection.server.hosts.first())
        assertEquals("/app/motoservice.apk", server.takeRequest().url.encodedPath)
    }

    @Test
    fun `takes longer than the pinned client allows an API call, as a weak Wi-Fi needs`() {
        // About a second and a half for the body, against a call limit of half a second.
        val slow =
            MockResponse
                .Builder()
                .body(Buffer().write(apk))
                .throttleBody(apk.size / 3L, 500, TimeUnit.MILLISECONDS)
                .build()
        val connection =
            pinnedServer(slow, listOf("127.0.0.1")) { trust ->
                WorkshopTls
                    .client(trust)
                    .newBuilder()
                    .callTimeout(500, TimeUnit.MILLISECONDS)
                    .build()
            }

        runBlocking { connection.downloadApp(AppOffer("1.4.0-canary.7", 10_400_007, sha256), target) {} }

        assertArrayEquals(apk, target.readBytes())
    }

    /** Serves [response] over HTTPS from a workshop CA's certificate, and pairs a connection with it. */
    private fun pinnedServer(
        response: MockResponse,
        hosts: List<String>,
        clientFor: (X509TrustManager) -> OkHttpClient = WorkshopTls::client,
    ): ServerConnection {
        val ca =
            HeldCertificate
                .Builder()
                .certificateAuthority(0)
                .commonName("Workshop CA")
                .build()
        val leaf =
            HeldCertificate
                .Builder()
                .signedBy(ca)
                .addSubjectAlternativeName("127.0.0.1")
                .build()
        server.useHttps(
            HandshakeCertificates
                .Builder()
                .heldCertificate(leaf, ca.certificate)
                .build()
                .sslSocketFactory(),
        )
        server.enqueue(response)
        server.start(InetAddress.getByName("127.0.0.1"), 0)
        return ServerConnection(PairedServer(ca.certificate.encoded, server.port, hosts), clientFor)
    }
}
