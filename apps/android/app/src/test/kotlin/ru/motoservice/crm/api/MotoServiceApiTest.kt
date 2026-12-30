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
    fun `leaves a network failure an IOException, never an answer`() {
        server.close()

        assertThrows(IOException::class.java) { runBlocking { api.getMeta() } }
    }
}
