package ru.motoservice.crm.api

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.Serializable
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test
import ru.motoservice.crm.api.generated.CreateClientRequestInput
import ru.motoservice.crm.api.generated.Meta
import ru.motoservice.crm.api.generated.MotoServiceApi
import ru.motoservice.crm.api.generated.ScanResolveRequestInput
import java.io.IOException

class MotoServiceApiTest {
    private val server = MockWebServer()
    private lateinit var transport: ApiTransport
    private lateinit var api: MotoServiceApi

    @Before
    fun start() {
        server.start()
        transport = ApiTransport(OkHttpClient(), server.url("/"))
        api = MotoServiceApi(transport)
    }

    @After
    fun stop() {
        server.close()
    }

    private fun answer(
        code: Int,
        body: String,
    ) {
        server.enqueue(
            MockResponse
                .Builder()
                .code(code)
                .addHeader("Content-Type", "application/json")
                .body(body)
                .build(),
        )
    }

    @Test
    fun `reads meta, ignoring properties a newer server added`() {
        answer(
            200,
            """{"serverVersion":"1.4.0","apiVersion":1,"minAppVersionCode":10400001,""" +
                """"latestAppVersionCode":10400007,"addedLater":true}""",
        )

        val meta = runBlocking { api.getMeta() }

        assertEquals(Meta("1.4.0", 1, 10_400_001, 10_400_007), meta)
        val request = server.takeRequest()
        assertEquals("GET", request.method)
        assertEquals("/api/v1/meta", request.url.encodedPath)
        assertEquals("application/json", request.headers["Accept"])
    }

    @Test
    fun `reads the app's version name and SHA-256, which an older server doesn't send`() {
        val sha256 = "ab".repeat(32)
        answer(
            200,
            """{"serverVersion":"1.4.0","apiVersion":1,"minAppVersionCode":1,"latestAppVersionCode":10400007,""" +
                """"latestAppVersionName":"1.4.0-canary.7","latestAppSha256":"$sha256"}""",
        )

        val meta = runBlocking { api.getMeta() }

        assertEquals("1.4.0-canary.7", meta.latestAppVersionName)
        assertEquals(sha256, meta.latestAppSha256)
    }

    @Test
    fun `reads a null the contract allows`() {
        answer(
            200,
            """{"serverVersion":"0.0.0-dev","apiVersion":1,"minAppVersionCode":1,"latestAppVersionCode":null}""",
        )

        assertNull(runBlocking { api.getMeta() }.latestAppVersionCode)
    }

    @Test
    fun `sends a JSON body`() {
        answer(200, """{"kind":"workshop_label","matches":[]}""")

        val resolution = runBlocking { api.resolveScan(ScanResolveRequestInput("MS1:work_order:7")) }

        assertEquals("workshop_label", resolution.kind)
        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/v1/scan/resolve", request.url.encodedPath)
        assertEquals("""{"code":"MS1:work_order:7"}""", request.body?.utf8())
        assertEquals("application/json; charset=utf-8", request.headers["Content-Type"])
    }

    @Test
    fun `sends the Idempotency-Key of a posting as a header`() {
        answer(
            201,
            """{"id":"c1","type":"individual","name":"Test Client","phone":null,"contacts":null,""" +
                """"email":null,"address":null,"notes":null,"vehicleCount":0,"archivedAt":null,""" +
                """"version":1,"createdAt":1,"updatedAt":1}""",
        )

        val created =
            runBlocking { api.createClient("key-1", CreateClientRequestInput(type = "individual", name = "Test Client")) }

        assertEquals("c1", created.id)
        val request = server.takeRequest()
        assertEquals("key-1", request.headers["Idempotency-Key"])
        assertEquals("""{"type":"individual","name":"Test Client"}""", request.body?.utf8())
    }

    @Test
    fun `leaves out a header without a value`() {
        answer(200, "{}")

        runBlocking {
            transport.send(method = "POST", path = listOf("notes"), requestHeaders = listOf("x-trace" to null))
        }

        assertNull(server.takeRequest().headers["X-Trace"])
    }

    @Serializable
    private data class Note(
        val text: String?,
        val author: String? = null,
    )

    @Test
    fun `writes a required null, and leaves out an optional property without a value`() {
        answer(200, "{}")

        runBlocking {
            transport.send(method = "POST", path = listOf("notes"), body = ApiBody(Note(text = null), Note.serializer()))
        }

        assertEquals("""{"text":null}""", server.takeRequest().body?.utf8())
    }

    @Test
    fun `turns an API error into an ApiException with its code`() {
        answer(401, """{"error":{"code":"UNAUTHENTICATED","message":"Sign in first"}}""")

        val error = assertThrows(ApiException::class.java) { runBlocking { api.getMeta() } }

        assertEquals(401, error.status)
        assertEquals(ApiException.UNAUTHENTICATED, error.code)
        assertEquals("Sign in first", error.message)
    }

    @Test
    fun `takes an error that is no API error for INTERNAL`() {
        answer(502, "<html>Bad gateway</html>")

        val error = assertThrows(ApiException::class.java) { runBlocking { api.getMeta() } }

        assertEquals(502, error.status)
        assertEquals(ApiException.INTERNAL, error.code)
    }

    @Test
    fun `refuses a success that doesn't match the contract`() {
        answer(200, """{"serverVersion":"1.4.0"}""")

        val error = assertThrows(ApiException::class.java) { runBlocking { api.getMeta() } }

        assertEquals(ApiException.INTERNAL, error.code)
    }

    @Test
    fun `sends a POST without a body with no content type, as signing out does`() {
        server.enqueue(MockResponse.Builder().code(204).build())

        runBlocking { api.signOut() }

        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/v1/auth/sign-out", request.url.encodedPath)
        assertEquals(null, request.headers["Content-Type"])
        assertEquals(0L, request.bodySize)
    }

    @Test
    fun `encodes path segments and leaves out a missing query parameter`() {
        answer(200, "{}")

        runBlocking {
            transport.send(
                method = "POST",
                path = listOf("api", "v1", "things", "a b/c"),
                query = listOf("expand" to null, "q" to "x&y"),
            )
        }

        val url = server.takeRequest().url
        assertEquals("/api/v1/things/a%20b%2Fc", url.encodedPath)
        assertEquals("q=x%26y", url.encodedQuery)
    }

    @Test
    fun `sends the headers it was made with on every request`() {
        answer(200, """{"kind":"unknown","matches":[]}""")
        val headers = mapOf("X-Motoservice-Device" to "device-credential-1", "X-Motoservice-Session" to "session-token-1")
        val signedIn = MotoServiceApi(ApiTransport(OkHttpClient(), server.url("/"), headers))

        runBlocking { signedIn.resolveScan(ScanResolveRequestInput("4601234567890")) }

        val request = server.takeRequest()
        assertEquals("device-credential-1", request.headers["X-Motoservice-Device"])
        assertEquals("session-token-1", request.headers["X-Motoservice-Session"])
        assertEquals("application/json", request.headers["Accept"])
    }

    @Test
    fun `reads how long a refusal says to wait, when it says so in seconds`() {
        val error = """{"error":{"code":"RATE_LIMITED","message":"Too many attempts"}}"""
        listOf("120", "0", "Wed, 21 Oct 2026 07:28:00 GMT", "-1").forEach { retryAfter ->
            server.enqueue(
                MockResponse
                    .Builder()
                    .code(429)
                    .addHeader("Retry-After", retryAfter)
                    .body(error)
                    .build(),
            )
        }
        answer(429, error)

        val refusals = List(5) { assertThrows(ApiException::class.java) { runBlocking { api.getMeta() } } }

        assertEquals(List(5) { ApiException.RATE_LIMITED }, refusals.map { it.code })
        assertEquals(listOf(120L, 0L, null, null, null), refusals.map { it.retryAfterSeconds })
    }

    @Test
    fun `leaves a network failure an IOException, never an answer`() {
        server.close()

        assertThrows(IOException::class.java) { runBlocking { api.getMeta() } }
    }
}
