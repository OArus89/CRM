package ru.motoservice.crm.uploads

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.SocketEffect
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.AccountOutcome
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.account.DEVICE_HEADER
import ru.motoservice.crm.account.DeviceSecrets
import ru.motoservice.crm.account.FakeCipher
import ru.motoservice.crm.account.MemoryServers
import ru.motoservice.crm.account.MemorySlots
import ru.motoservice.crm.account.SESSION_HEADER
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.server.ServerConnection
import ru.motoservice.crm.ui.uploadsState
import java.net.InetAddress
import java.nio.file.Files
import java.util.concurrent.TimeUnit

/**
 * The upload queue end to end, against a server that presents the workshop's certificate
 * (docs/modules/work-orders.md, App; spec §15, case 5): whose records go, in what order, what each
 * answer makes of them, and how long they wait for their users.
 */
class UploadsTest {
    private val workshopCa =
        HeldCertificate
            .Builder()
            .certificateAuthority(0)
            .commonName("Workshop CA")
            .build()
    private val mock = MockWebServer()
    private val directory = Files.createTempDirectory("uploads").toFile()
    private val store = UploadStore(directory, FakeCipher())
    private val servers = MemoryServers()
    private val keys = FakeCipher()
    private val secrets = DeviceSecrets(MemorySlots(), keys)
    private val account = Account(servers, secrets, wipeCache = {}, dropUploads = store::dropAll, io = Dispatchers.Unconfined)
    private val scheduler = FakeScheduler()
    private var now = T0
    private val sessions = UploadSessions(store, account, scheduler) { now }
    private val queue = UploadQueue(store, account, scheduler)
    private val link = FakeLink()
    private val sender = UploadSender(store, account, sessions, link) { now }

    @Before
    fun start() {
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
        mock.start(InetAddress.getByName(HOST), 0)
        val paired = PairedServer(workshopCa.certificate.encoded, mock.port, listOf(HOST))
        servers.server = paired
        secrets.saveCredential(CREDENTIAL)
        link.server = ConnectionUploadServer(ServerConnection(paired))
        runBlocking { account.load() }
    }

    @After
    fun stop() {
        mock.close()
        directory.deleteRecursively()
    }

    @Test
    fun `a record goes under its owner's session with the key made with it, and is gone once the server took it`() {
        signIn(ANNA)
        val runs = scheduler.sends
        val id = enqueue(ORDER_1, "Chain replaced")
        val key = keyOf(id)
        answer(201, "{}")

        assertEquals(runs + 1, scheduler.sends)
        assertEquals(SendResult.DONE, run())

        mock.takeRequest()
        val sent = mock.takeRequest()
        assertEquals("POST", sent.method)
        assertEquals("/api/v1/work-orders/wo1/comments", sent.url.encodedPath)
        assertEquals(body("Chain replaced"), sent.body?.utf8())
        assertEquals(key, sent.headers["Idempotency-Key"])
        assertEquals(CREDENTIAL, sent.headers[DEVICE_HEADER])
        assertEquals(token(ANNA), sent.headers[SESSION_HEADER])
        assertEquals(emptyList<QueuedItem>(), store.read().items)
    }

    @Test
    fun `a lost answer or a 5xx sends the record again with the same key, so the server posts it once`() {
        signIn(ANNA)
        val id = enqueue(ORDER_1, "Chain replaced")
        val key = keyOf(id)
        answer(503, error("SAFE_MODE"))
        mock.enqueue(
            MockResponse
                .Builder()
                .onResponseStart(SocketEffect.CloseSocket())
                .build(),
        )
        answer(201, "{}")

        assertEquals(SendResult.RETRY, run())
        assertEquals(UploadState.WAITING to 1, stateOf(id)?.let { it.state to it.attempts })
        repeat(2) { if (store.read().items.isNotEmpty()) run() }

        assertEquals(emptyList<QueuedItem>(), store.read().items)
        mock.takeRequest()
        // The 5xx, the lost answer, and the one that came.
        val keys = List(mock.requestCount - 1) { mock.takeRequest().headers["Idempotency-Key"] }
        assertEquals(List(3) { key }, keys)
    }

    @Test
    fun `ten failed tries make a record stuck, another order's go on, and its own wait behind it until it is retried`() {
        signIn(ANNA)
        val first = enqueue(ORDER_1, "Chain replaced")
        val second = enqueue(ORDER_1, "Chain tensioned")
        val other = enqueue(ORDER_2, "Brakes bled")
        answer(500, error("INTERNAL"))
        answer(201, "{}")
        assertEquals(SendResult.RETRY, run())
        mock.takeRequest()
        assertEquals(listOf(body("Chain replaced"), body("Brakes bled")), List(2) { mock.takeRequest().body?.utf8() })
        val key = keyOf(first)

        repeat(MAX_TRIES - 1) {
            answer(500, error("INTERNAL"))
            run()
        }

        assertEquals(UploadState.STUCK to MAX_TRIES, stateOf(first)?.let { it.state to it.attempts })
        assertEquals(UploadState.WAITING to 0, stateOf(second)?.let { it.state to it.attempts })
        assertNull(stateOf(other))
        assertEquals(SendResult.DONE, run())
        assertEquals(List(MAX_TRIES - 1) { key }, List(MAX_TRIES - 1) { mock.takeRequest().headers["Idempotency-Key"] })

        assertTrue(runBlocking { queue.retry(first) })
        answer(201, "{}")
        answer(201, "{}")
        assertEquals(SendResult.DONE, run())

        val retried = mock.takeRequest()
        assertEquals(key, retried.headers["Idempotency-Key"])
        assertEquals(body("Chain replaced"), retried.body?.utf8())
        assertEquals(body("Chain tensioned"), mock.takeRequest().body?.utf8())
        assertEquals(emptyList<QueuedItem>(), store.read().items)
    }

    @Test
    fun `a 429 waits out its Retry-After`() {
        signIn(ANNA)
        val id = enqueue(ORDER_1, "Chain replaced")
        answer(429, error("RATE_LIMITED"), retryAfter = "120")

        assertEquals(SendResult.RETRY, run())
        now += TimeUnit.SECONDS.toMillis(119)
        assertEquals(SendResult.RETRY, run())
        assertEquals(2, mock.requestCount)
        now += TimeUnit.SECONDS.toMillis(1)
        answer(201, "{}")
        assertEquals(SendResult.DONE, run())

        assertNull(stateOf(id))
        assertEquals(3, mock.requestCount)
    }

    @Test
    fun `a refused record keeps its reason, never goes again, and the records behind it go on`() {
        signIn(ANNA)
        val refused = enqueue(ORDER_1, "Reading 1200")
        val next = enqueue(ORDER_1, "Chain replaced")
        answer(403, error("FORBIDDEN"))
        answer(201, "{}")

        assertEquals(SendResult.DONE, run())
        assertEquals(SendResult.DONE, run())

        assertEquals(UploadState.REFUSED to "FORBIDDEN", stateOf(refused)?.let { it.state to it.refusal })
        assertNull(stateOf(next))
        assertEquals(3, mock.requestCount)
        assertFalse(runBlocking { queue.retry(refused) })
        assertTrue(runBlocking { queue.delete(refused) })
        assertEquals(emptyList<QueuedItem>(), store.read().items)
    }

    @Test
    fun `with no host answering, each record the run would send counts a failed try, and none is lost`() {
        signIn(ANNA)
        val first = enqueue(ORDER_1, "Chain replaced")
        val other = enqueue(ORDER_2, "Brakes bled")
        mock.close()

        assertEquals(SendResult.RETRY, run())

        assertEquals(listOf(1, 1), listOf(first, other).map { stateOf(it)?.attempts })
    }

    @Test
    fun `without a network nothing is tried, and no try fails`() {
        signIn(ANNA)
        val id = enqueue(ORDER_1, "Chain replaced")
        link.online = false

        assertEquals(SendResult.RETRY, run())

        assertEquals(0, stateOf(id)?.attempts)
        assertEquals(1, mock.requestCount)
    }

    @Test
    fun `an ended session keeps the records for the user's next sign-in, and sends nothing more`() {
        signIn(ANNA)
        enqueue(ORDER_1, "Chain replaced")
        enqueue(ORDER_2, "Brakes bled")
        answer(401, error("UNAUTHENTICATED"))

        assertEquals(SendResult.DONE, run())

        assertEquals(AccountState.SignedOut(sessionEnded = true), account.state.value)
        assertEquals(2, store.read().items.size)
        assertEquals(2, mock.requestCount)
        signIn(ANNA)
        answer(201, "{}")
        answer(201, "{}")
        assertEquals(SendResult.DONE, run())
        assertEquals(emptyList<QueuedItem>(), store.read().items)
    }

    @Test
    fun `while the password must change the records wait, and go once it changed`() {
        signIn(ANNA)
        val id = enqueue(ORDER_1, "Chain replaced")
        answer(403, error("PASSWORD_CHANGE_REQUIRED"))

        assertEquals(SendResult.DONE, run())
        assertEquals(SendResult.DONE, run())

        assertTrue(sessions.paused(ANNA))
        assertEquals(UploadState.WAITING to 0, stateOf(id)?.let { it.state to it.attempts })
        assertEquals(2, mock.requestCount)
        sessions.resume()
        answer(201, "{}")
        assertEquals(SendResult.DONE, run())
        assertNull(stateOf(id))
    }

    @Test
    fun `a revoked phone drops every user's records, and says how many`() {
        signIn(BORIS)
        enqueue(ORDER_1, "Brakes bled")
        signOut()
        signIn(ANNA)
        enqueue(ORDER_2, "Chain replaced")
        enqueue(null, "Reading 1200")
        answer(401, error("DEVICE_NOT_PAIRED"))

        assertEquals(SendResult.DONE, run())

        assertEquals(AccountState.Unpaired(revoked = true, droppedUploads = 3), account.state.value)
        assertEquals(emptyList<QueuedItem>(), store.read().items)
        assertFalse(directory.resolve("queue.json").exists())
    }

    @Test
    fun `a record goes only under its owner's session, and another user signed in neither sees nor sends it`() {
        signIn(ANNA)
        val id = enqueue(ORDER_1, "Chain replaced")
        signOut()
        signIn(BORIS)

        assertEquals(SendResult.DONE, run())

        // Signing in, out, and in again: nothing of Anna's went under Boris's session.
        assertEquals(3, mock.requestCount)
        assertFalse(runBlocking { queue.retry(id) })
        assertFalse(runBlocking { queue.delete(id) })
        assertNull(runBlocking { queue.label(id) })
        val seen = uploadsState(store.items.value, BORIS, emptyMap(), null)
        assertEquals(emptyList<Any>(), seen.mine)
        assertEquals(1, seen.onPhone)
        assertTrue(seen.others)
        assertEquals(0, sessions.countOf(BORIS))

        signOut()
        signIn(ANNA)
        assertEquals("Comment to order 1", runBlocking { queue.label(id) })
        answer(201, "{}")
        assertEquals(SendResult.DONE, run())
        repeat(5) { mock.takeRequest() }
        assertEquals(token(ANNA), mock.takeRequest().headers[SESSION_HEADER])
    }

    @Test
    fun `records still unsent seven days after their user signed out are deleted, and that user's next sign-in says so, once`() {
        signIn(ANNA)
        enqueue(ORDER_1, "Chain replaced")
        signOut()

        now += TimeUnit.DAYS.toMillis(6)
        runBlocking { sessions.settle() }
        assertEquals(1, store.read().items.size)
        assertEquals(T0 + KEEP_MILLIS, scheduler.expiry)
        now += TimeUnit.DAYS.toMillis(2)
        runBlocking { sessions.settle() }

        assertEquals(emptyList<QueuedItem>(), store.read().items)
        assertNull(scheduler.expiry)
        signIn(BORIS)
        signOut()
        assertTrue(signIn(ANNA))
        signOut()
        assertFalse(signIn(ANNA))
    }

    @Test
    fun `six days after the sign-out, the records go at the user's next sign-in`() {
        signIn(ANNA)
        val id = enqueue(ORDER_1, "Chain replaced")
        signOut()
        now += TimeUnit.DAYS.toMillis(6)

        assertFalse(signIn(ANNA))
        answer(201, "{}")

        assertEquals(SendResult.DONE, run())
        assertNull(stateOf(id))
    }

    @Test
    fun `after a restart the phone asks the server who is signed in before it sends`() {
        signIn(ANNA)
        val id = enqueue(ORDER_1, "Chain replaced")
        runBlocking { account.load() }
        answer(200, """{${user(ANNA)},"expiresAt":2}""")
        answer(201, "{}")

        assertEquals(SendResult.DONE, run())

        mock.takeRequest()
        assertEquals("/api/v1/auth/session", mock.takeRequest().url.encodedPath)
        assertEquals("/api/v1/work-orders/wo1/comments", mock.takeRequest().url.encodedPath)
        assertNull(stateOf(id))
    }

    /**
     * While the Keystore fails to open the phone's secrets (#69), no one can say who is signed in:
     * the records stay as they are, nothing is sent, and once the secrets open they go, under the
     * user the server then names.
     */
    @Test
    fun `while the phone's secrets don't open, the records stay as they are and nothing goes, and once they open the records go`() {
        signIn(ANNA)
        val id = enqueue(ORDER_1, "Chain replaced")
        val waiting = store.read()
        keys.failingOnce += "device_credential"
        runBlocking { account.load() }
        assertEquals(AccountState.SecretsUnavailable, account.state.value)
        val following = CoroutineScope(Dispatchers.Default).launch { queue.sendOnSignIn() }
        val requests = mock.requestCount
        val runs = scheduler.sends

        assertEquals(SendResult.DONE, run())
        runBlocking { sessions.settle() }

        assertEquals(requests, mock.requestCount)
        assertEquals(waiting, store.read())
        assertEquals(runs, scheduler.sends)
        runBlocking {
            account.load(again = true)
            // The queue is asked to go as soon as someone is signed in again.
            withTimeout(TIMEOUT_MILLIS) { while (scheduler.sends == runs) delay(10) }
        }
        following.cancel()
        answer(200, """{${user(ANNA)},"expiresAt":2}""")
        answer(201, "{}")
        assertEquals(SendResult.DONE, run())
        assertNull(stateOf(id))
    }

    @Test
    fun `nothing is queued while no one the server named is signed in`() {
        assertNull(runBlocking { queue.enqueue(comment(ORDER_1, "Chain replaced")) })
        signIn(ANNA)
        runBlocking { account.load() }

        assertNull(runBlocking { queue.enqueue(comment(ORDER_1, "Chain replaced")) })
        assertEquals(emptyList<QueuedItem>(), store.read().items)
    }

    /** Signs [user] in, as the sign-in form does. Whether they are then told that their records waited too long. */
    private fun signIn(user: String): Boolean {
        answer(200, """{${user(user)},"expiresAt":2,"token":"${token(user)}"}""")
        assertEquals(AccountOutcome.Done, runBlocking { account.signIn(checkNotNull(link.server), user, "secret") })
        return runBlocking { sessions.signedIn(user) }
    }

    /** Signs the user out, and keeps their records, as the phone then settles them. */
    private fun signOut() {
        answer(204, "")
        runBlocking {
            account.signOut(checkNotNull(link.server))
            sessions.settle()
        }
    }

    private fun enqueue(
        group: String?,
        text: String,
    ): String = checkNotNull(runBlocking { queue.enqueue(comment(group, text)) })

    private fun run(): SendResult = runBlocking { sender.run() }

    private fun stateOf(id: String): QueuedItem? = store.read().items.singleOrNull { it.id == id }

    private fun keyOf(id: String): String = checkNotNull(store.open(checkNotNull(stateOf(id)))).idempotencyKey

    private fun answer(
        code: Int,
        body: String,
        retryAfter: String? = null,
    ) {
        mock.enqueue(
            MockResponse
                .Builder()
                .code(code)
                .addHeader("Content-Type", "application/json")
                .apply { retryAfter?.let { addHeader("Retry-After", it) } }
                .body(body)
                .build(),
        )
    }

    private fun comment(
        group: String?,
        text: String,
    ): UploadRequest {
        // Each order's records go to it; one of no order, such as a reading, to none.
        val number = group?.removePrefix("work_order:") ?: "none"
        return UploadRequest(
            kind = "work_order.comment",
            group = group,
            label = "Comment to order $number",
            method = "POST",
            path = listOf("api", "v1", "work-orders", "wo$number", "comments"),
            body = buildJsonObject { put("text", JsonPrimitive(text)) },
        )
    }

    private companion object {
        const val HOST = "127.0.0.1"
        const val CREDENTIAL = "device-credential-1"
        const val ORDER_1 = "work_order:1"
        const val ORDER_2 = "work_order:2"
        const val T0 = 1_800_000_000_000L
        const val TIMEOUT_MILLIS = 5_000L

        fun token(user: String) = "session-token-$user"

        fun body(text: String) = """{"text":"$text"}"""

        fun user(id: String) = """"user":{"id":"$id","login":"$id","displayName":"User $id"},"permissions":["work_orders.read"]"""

        fun error(code: String) = """{"error":{"code":"$code","message":"Refused"}}"""
    }
}
