package ru.motoservice.crm.account

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import ru.motoservice.crm.api.ApiException
import ru.motoservice.crm.api.generated.ScanResolveRequestInput
import ru.motoservice.crm.pairing.PairedServer

/** The phone's account with its server, answer by answer (architecture §7.4, §13; AUTH-001, AUTH-007). */
class AccountTest {
    private val mock = MockWebServer()
    private val server = MockServer(mock)
    private val slots = MemorySlots()
    private val cipher = FakeCipher()
    private val secrets = DeviceSecrets(slots, cipher)
    private val servers = MemoryServers()
    private var cacheWipes = 0

    // The upload queue, as the account sees it: how many records it holds, and how often it was dropped.
    private var queued = 0
    private var queueDrops = 0
    private val account = newAccount()
    private val paired =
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

    @Test
    fun `pairs with the owner's code as a phone, and keeps the credential and the server`() {
        answer(200, PAIRED)

        val outcome = runBlocking { account.pair(server, paired, "ABCD-EFGH", "Pixel 7") }

        assertEquals(AccountOutcome.Done, outcome)
        val request = mock.takeRequest()
        assertEquals("/api/v1/devices/pair", request.url.encodedPath)
        assertEquals("""{"kind":"phone","code":"ABCD-EFGH","name":"Pixel 7"}""", request.body?.utf8())
        assertNull(request.headers[DEVICE_HEADER])
        assertEquals(CREDENTIAL, secrets.credential)
        assertArrayEquals(paired.caCertificateDer, servers.server?.caCertificateDer)
        assertEquals(AccountState.SignedOut(), account.state.value)
    }

    @Test
    fun `a refused code pairs nothing, and says why`() {
        answer(401, error("INVALID_PAIRING_CODE"))
        answer(409, error("WRONG_DEVICE_KIND"))
        answer(429, error("RATE_LIMITED"), retryAfter = "600")

        val outcomes = runBlocking { List(3) { account.pair(server, paired, "ABCD-EFGH", "Pixel 7") } }

        assertEquals(
            listOf(
                AccountOutcome.Refused("INVALID_PAIRING_CODE"),
                AccountOutcome.Refused("WRONG_DEVICE_KIND"),
                AccountOutcome.Refused("RATE_LIMITED", retryAfterSeconds = 600),
            ),
            outcomes,
        )
        assertNothingKept()
    }

    @Test
    fun `a lost connection pairs nothing`() {
        assertEquals(AccountOutcome.Unreachable, runBlocking { account.pair(UnreachableServer, paired, "ABCD-EFGH", "Pixel 7") })
        assertNothingKept()
    }

    @Test
    fun `a pairing the phone can't keep leaves nothing behind`() {
        answer(200, PAIRED)
        servers.failing = true

        assertEquals(AccountOutcome.NotKept, runBlocking { account.pair(server, paired, "ABCD-EFGH", "Pixel 7") })
        servers.failing = false
        assertNothingKept()
    }

    @Test
    fun `signs in with the device credential, and keeps the session token`() {
        pair()
        answer(200, SIGNED_IN)

        val outcome = runBlocking { account.signIn(server, "anna", "secret") }

        assertEquals(AccountOutcome.Done, outcome)
        val request = mock.takeRequest()
        assertEquals("/api/v1/auth/sign-in", request.url.encodedPath)
        assertEquals("""{"login":"anna","password":"secret"}""", request.body?.utf8())
        assertEquals(CREDENTIAL, request.headers[DEVICE_HEADER])
        assertNull(request.headers[SESSION_HEADER])
        assertEquals(TOKEN, secrets.sessionToken)
        assertEquals(AccountState.SignedIn(SignedInUser("u1", "Anna Petrova", setOf("scan.resolve"))), account.state.value)
    }

    @Test
    fun `a wrong password or a lost connection signs no one in`() {
        pair()
        answer(401, error("INVALID_CREDENTIALS"))
        answer(429, error("RATE_LIMITED"), retryAfter = "90")

        val outcomes =
            runBlocking {
                listOf(
                    account.signIn(server, "anna", "wrong"),
                    account.signIn(server, "anna", "wrong"),
                    account.signIn(UnreachableServer, "anna", "secret"),
                )
            }

        assertEquals(
            listOf(
                AccountOutcome.Refused("INVALID_CREDENTIALS"),
                AccountOutcome.Refused("RATE_LIMITED", retryAfterSeconds = 90),
                AccountOutcome.Unreachable,
            ),
            outcomes,
        )
        assertNull(secrets.sessionToken)
        assertEquals(AccountState.SignedOut(), account.state.value)
    }

    @Test
    fun `every request carries the device credential and the session token`() {
        signIn()
        answer(200, """{"kind":"workshop_label","matches":[]}""")

        runBlocking { account.call(server) { it.resolveScan(ScanResolveRequestInput("MS1:work_order:7")) } }

        val request = mock.takeRequest()
        assertEquals(CREDENTIAL, request.headers[DEVICE_HEADER])
        assertEquals(TOKEN, request.headers[SESSION_HEADER])
    }

    @Test
    fun `an ended session forgets the token and the cache, and keeps the pairing`() {
        signIn()
        answer(401, error("UNAUTHENTICATED"))

        val error = assertThrows(ApiException::class.java) { runBlocking { account.call(server) { it.getSession() } } }

        assertEquals("UNAUTHENTICATED", error.code)
        assertEquals(AccountState.SignedOut(sessionEnded = true), account.state.value)
        assertNull(secrets.sessionToken)
        assertEquals(CREDENTIAL, secrets.credential)
        assertEquals(1, cacheWipes)
    }

    @Test
    fun `a revoked phone forgets its credential, its session, its server and the cache`() {
        signIn()
        answer(401, error("DEVICE_NOT_PAIRED"))

        assertThrows(ApiException::class.java) { runBlocking { account.call(server) { it.getSession() } } }

        assertEquals(AccountState.Unpaired(revoked = true), account.state.value)
        assertNull(secrets.credential)
        assertNull(secrets.sessionToken)
        assertNull(servers.server)
        assertEquals(1, cacheWipes)
    }

    @Test
    fun `a revoked phone drops every user's unsent records, and says how many`() {
        signIn()
        queued = 3
        answer(401, error("DEVICE_NOT_PAIRED"))

        assertThrows(ApiException::class.java) { runBlocking { account.call(server) { it.getSession() } } }

        assertEquals(AccountState.Unpaired(revoked = true, droppedUploads = 3), account.state.value)
        assertEquals(0, queued)
    }

    @Test
    fun `an ended session keeps the unsent records, which wait for their users`() {
        signIn()
        val drops = queueDrops
        queued = 2
        answer(401, error("UNAUTHENTICATED"))

        assertThrows(ApiException::class.java) { runBlocking { account.call(server) { it.getSession() } } }

        assertEquals(AccountState.SignedOut(sessionEnded = true), account.state.value)
        assertEquals(2, queued)
        assertEquals(drops, queueDrops)
    }

    @Test
    fun `a request made for one user is never sent under another's session`() {
        signIn()
        var sent: Map<String, String>? = null

        assertThrows(SessionChangedException::class.java) { runBlocking { account.callAs("u2") { sent = it } } }
        runBlocking { account.callAs("u1") { sent = it } }

        assertEquals(TOKEN, sent?.get(SESSION_HEADER))
        runBlocking { account.load() }
        // After a restart, until the server says who is signed in, nothing is sent for anyone.
        assertThrows(SessionChangedException::class.java) { runBlocking { account.callAs("u1") {} } }
    }

    @Test
    fun `an answer that comes after someone signed in anew ends no session`() {
        signIn()
        val held = HeldServer()

        runBlocking {
            val late = async { runCatching { account.call(held) { it.getSession() } } }
            held.sent.await()
            // Meanwhile the user signs out and someone signs in.
            answer(204, "")
            account.signOut(server)
            answer(200, SIGNED_IN.replace(TOKEN, "session-token-2"))
            account.signIn(server, "anna", "secret")
            held.refusal.complete(ApiException(401, ApiException.UNAUTHENTICATED, "The session ended"))
            late.await()
        }

        assertEquals("session-token-2", secrets.sessionToken)
        assertTrue(account.state.value is AccountState.SignedIn)
    }

    @Test
    fun `a revocation that comes after the phone paired anew forgets nothing`() {
        pair()
        val held = HeldServer()

        runBlocking {
            val late = async { runCatching { account.call(held) { it.getSession() } } }
            held.sent.await()
            answer(200, PAIRED.replace(CREDENTIAL, "device-credential-2"))
            account.pair(server, paired, "WXYZ-2345", "Pixel 7")
            held.refusal.complete(ApiException(401, ApiException.DEVICE_NOT_PAIRED, "Revoked"))
            late.await()
        }

        assertEquals("device-credential-2", secrets.credential)
        assertEquals(AccountState.SignedOut(), account.state.value)
    }

    @Test
    fun `signing out forgets the session and the cache, and ends the session on the server`() {
        signIn()
        answer(204, "")

        val answered = runBlocking { account.signOut(server) }

        assertTrue(answered)
        val request = mock.takeRequest()
        assertEquals("/api/v1/auth/sign-out", request.url.encodedPath)
        assertEquals(TOKEN, request.headers[SESSION_HEADER])
        assertNull(secrets.sessionToken)
        assertEquals(CREDENTIAL, secrets.credential)
        assertEquals(AccountState.SignedOut(), account.state.value)
        assertEquals(1, cacheWipes)
    }

    @Test
    fun `signing out forgets the session before the server answers, so a request cut off leaves nothing`() {
        signIn()
        val held = HeldServer()

        runBlocking {
            val signingOut = launch { account.signOut(held) }
            assertEquals(TOKEN, held.sent.await()[SESSION_HEADER])
            assertNull(secrets.sessionToken)
            assertEquals(AccountState.SignedOut(), account.state.value)
            // As when the app closes while no host answers.
            signingOut.cancelAndJoin()
        }

        assertNull(secrets.sessionToken)
        assertEquals(CREDENTIAL, secrets.credential)
        assertEquals(1, cacheWipes)
    }

    @Test
    fun `signing out with no server to answer still forgets the session on the phone`() {
        signIn()

        val answered = runBlocking { account.signOut(UnreachableServer) }

        assertEquals(false, answered)
        assertNull(secrets.sessionToken)
        assertEquals(AccountState.SignedOut(), account.state.value)
    }

    @Test
    fun `after a restart, the phone is paired only with both its server and its credential`() {
        signIn()

        val restarted = newAccount()
        val server = runBlocking { restarted.load() }

        assertArrayEquals(paired.caCertificateDer, server?.caCertificateDer)
        assertEquals(AccountState.SignedIn(user = null), restarted.state.value)

        // A server pinned before devices, with no credential, is forgotten.
        secrets.forgetAll()
        val unpaired = newAccount()
        assertNull(runBlocking { unpaired.load() })
        assertEquals(AccountState.Unpaired(), unpaired.state.value)
        assertNull(servers.server)
    }

    @Test
    fun `a credential whose key is gone leaves the phone unpaired`() {
        signIn()
        cipher.lostKey = true

        val restarted = newAccount()

        assertNull(runBlocking { restarted.load() })
        assertEquals(AccountState.Unpaired(), restarted.state.value)
        assertNull(servers.server)
        assertEquals(emptyMap<String, String>(), slots.values)
    }

    /**
     * The server ties Idempotency-Keys to the device, and a phone paired again is a new one: a start
     * that finds no pairing it can use drops what was queued under the old one, and says so.
     */
    @Test
    fun `a start that finds the pairing unreadable or incomplete drops every user's unsent records`() {
        signIn()
        cipher.lostKey = true
        queued = 2

        val unreadable = newAccount()
        assertNull(runBlocking { unreadable.load() })

        assertEquals(AccountState.Unpaired(droppedUploads = 2), unreadable.state.value)
        assertEquals(0, queued)

        // A pairing left incomplete: a server, and no credential.
        cipher.lostKey = false
        servers.server = paired
        queued = 1
        val incomplete = newAccount()
        assertNull(runBlocking { incomplete.load() })

        assertEquals(AccountState.Unpaired(droppedUploads = 1), incomplete.state.value)
        assertEquals(0, queued)
        assertNull(servers.server)

        // A phone never paired holds none, and says nothing.
        val fresh = newAccount()
        assertNull(runBlocking { fresh.load() })
        assertEquals(AccountState.Unpaired(), fresh.state.value)
    }

    @Test
    fun `pairing anew and disconnecting drop the unsent records, and say nothing`() {
        queued = 1
        pair()
        assertEquals(0, queued)

        queued = 4
        runBlocking { account.forget(null) }

        assertEquals(AccountState.Unpaired(), account.state.value)
        assertEquals(0, queued)
    }

    /** A Keystore that fails for a moment makes no new device: what waits to go stays, as all the rest does (#69). */
    @Test
    fun `a Keystore that fails for a moment keeps every user's unsent records, and a key found gone drops them`() {
        signIn()
        queued = 3
        val drops = queueDrops
        cipher.failingOnce += "device_credential"
        val failed = newAccount()

        runBlocking { failed.load() }
        cipher.failingOnce += "device_credential"
        assertNull(runBlocking { failed.load(again = true) })

        assertEquals(AccountState.SecretsUnavailable, failed.state.value)
        assertEquals(3, queued)
        assertEquals(drops, queueDrops)
        cipher.lostKey = true
        assertNull(runBlocking { failed.load(again = true) })
        assertEquals(AccountState.Unpaired(droppedUploads = 3), failed.state.value)
        assertEquals(0, queued)
    }

    @Test
    fun `disconnecting a phone that failed to read its secrets drops the unsent records too`() {
        signIn()
        queued = 2
        cipher.failingOnce += "device_credential"
        val failed = newAccount()
        runBlocking { failed.load() }

        runBlocking { failed.forget(null) }

        assertEquals(AccountState.Unpaired(), failed.state.value)
        assertEquals(0, queued)
    }

    @Test
    fun `a Keystore that fails for a moment at a start keeps everything, and the next start reads it`() {
        signIn()
        val stored = slots.values.toMap()

        for (slot in stored.keys) {
            cipher.failingOnce += slot
            val failed = newAccount()
            assertArrayEquals(slot, paired.caCertificateDer, runBlocking { failed.load() }?.caCertificateDer)
            assertEquals(slot, AccountState.SecretsUnavailable, failed.state.value)
            assertEquals(slot, stored, slots.values)
            assertArrayEquals(slot, paired.caCertificateDer, servers.server?.caCertificateDer)
            assertEquals(slot, 0, cacheWipes)

            val next = newAccount()
            assertArrayEquals(slot, paired.caCertificateDer, runBlocking { next.load() }?.caCertificateDer)
            assertEquals(slot, AccountState.SignedIn(user = null), next.state.value)
        }

        // Its requests carry both again.
        val next = newAccount()
        runBlocking { next.load() }
        answer(200, SESSION)
        runBlocking { next.checkSession(server) }
        val request = mock.takeRequest()
        assertEquals(CREDENTIAL, request.headers[DEVICE_HEADER])
        assertEquals(TOKEN, request.headers[SESSION_HEADER])
    }

    @Test
    fun `a runtime error from a restarting keystore daemon at a start keeps everything too, and never crashes the app`() {
        signIn()
        val stored = slots.values.toMap()
        cipher.failure = { daemonRestarting() }
        cipher.failingOnce += "device_credential"
        val failed = newAccount()

        assertArrayEquals(paired.caCertificateDer, runBlocking { failed.load() }?.caCertificateDer)

        assertEquals(AccountState.SecretsUnavailable, failed.state.value)
        assertEquals(stored, slots.values)
        assertEquals(0, cacheWipes)
        // Read again once the daemon is back, everything opens.
        assertArrayEquals(paired.caCertificateDer, runBlocking { failed.load(again = true) }?.caCertificateDer)
        assertEquals(AccountState.SignedIn(user = null), failed.state.value)
    }

    @Test
    fun `a runtime error from the Keystore while pairing or signing in isn't kept, and never crashes the app`() {
        cipher.sealFailure = { daemonRestarting() }
        answer(200, PAIRED)

        assertEquals(AccountOutcome.NotKept, runBlocking { account.pair(server, paired, "ABCD-EFGH", "Pixel 7") })
        assertNothingKept()

        mock.takeRequest()
        cipher.sealFailure = null
        pair()
        cipher.sealFailure = { daemonRestarting() }
        answer(200, SIGNED_IN)
        assertEquals(AccountOutcome.NotKept, runBlocking { account.signIn(server, "anna", "secret") })
        assertNull(secrets.sessionToken)
        assertEquals(CREDENTIAL, secrets.credential)
    }

    @Test
    fun `a runtime error from the Keystore while it deletes the key still disconnects the phone, for good`() {
        signIn()
        cipher.deleteFailure = { daemonRestarting() }

        runBlocking { account.forget(null) }

        assertEquals(AccountState.Unpaired(), account.state.value)
        assertNothingKept()
        assertEquals(emptyMap<String, String>(), slots.values)
        assertEquals(1, cacheWipes)
        assertNull(runBlocking { newAccount().load() })
    }

    @Test
    fun `a phone that failed to read its secrets can still be disconnected, which forgets them all`() {
        signIn()
        cipher.failingOnce += "device_credential"
        val failed = newAccount()
        runBlocking { failed.load() }

        runBlocking { failed.forget(server) }

        assertEquals(AccountState.Unpaired(), failed.state.value)
        assertNothingKept()
        assertEquals(emptyMap<String, String>(), slots.values)
        assertEquals(1, cacheWipes)
    }

    @Test
    fun `a retry reads the secrets again once the Keystore works, and the same account is signed in`() {
        signIn()
        cipher.failingOnce += "device_credential"
        val restarted = newAccount()
        runBlocking { restarted.load() }
        assertEquals(AccountState.SecretsUnavailable, restarted.state.value)

        assertArrayEquals(paired.caCertificateDer, runBlocking { restarted.load(again = true) }?.caCertificateDer)

        assertEquals(AccountState.SignedIn(user = null), restarted.state.value)
        assertEquals(0, cacheWipes)
        answer(200, SESSION)
        runBlocking { restarted.checkSession(server) }
        val request = mock.takeRequest()
        assertEquals(CREDENTIAL, request.headers[DEVICE_HEADER])
        assertEquals(TOKEN, request.headers[SESSION_HEADER])
        // Read, it has nothing to read again.
        assertNull(runBlocking { restarted.load(again = true) })
    }

    @Test
    fun `a retry that fails again changes nothing, and one that finds the key gone unpairs the phone`() {
        signIn()
        val stored = slots.values.toMap()
        cipher.failingOnce += "device_credential"
        val restarted = newAccount()
        runBlocking { restarted.load() }

        cipher.failingOnce += "device_credential"
        assertNull(runBlocking { restarted.load(again = true) })
        assertEquals(AccountState.SecretsUnavailable, restarted.state.value)
        assertEquals(stored, slots.values)

        cipher.lostKey = true
        assertNull(runBlocking { restarted.load(again = true) })
        assertEquals(AccountState.Unpaired(), restarted.state.value)
        assertNull(servers.server)
        assertEquals(emptyMap<String, String>(), slots.values)
        assertEquals(1, cacheWipes)
    }

    @Test
    fun `a key the Keystore can't use at all goes when the phone is disconnected, and the next pairing seals with a new one`() {
        signIn()
        cipher.brokenKey = true
        val broken = newAccount()
        runBlocking { broken.load() }
        assertEquals(AccountState.SecretsUnavailable, broken.state.value)
        // Retrying doesn't help.
        assertNull(runBlocking { broken.load(again = true) })

        runBlocking { broken.forget(null) }
        answer(200, PAIRED.replace(CREDENTIAL, "device-credential-2"))

        assertEquals(AccountOutcome.Done, runBlocking { broken.pair(server, paired, "WXYZ-2345", "Pixel 7") })
        assertEquals("device-credential-2", secrets.credential)
        val restarted = newAccount()
        assertArrayEquals(paired.caCertificateDer, runBlocking { restarted.load() }?.caCertificateDer)
        assertEquals(AccountState.SignedOut(), restarted.state.value)
    }

    @Test
    fun `a credential that will never open unpairs the phone, though the Keystore failed to open the token`() {
        signIn()
        slots.values["device_credential"] = "not base64!"
        cipher.failingOnce += "session_token"
        val restarted = newAccount()

        assertNull(runBlocking { restarted.load() })
        assertEquals(AccountState.Unpaired(), restarted.state.value)
        assertNull(servers.server)
        assertEquals(emptyMap<String, String>(), slots.values)
        assertEquals(1, cacheWipes)
    }

    @Test
    fun `checking the session says who is signed in after a restart`() {
        signIn()
        val restarted = newAccount()
        runBlocking { restarted.load() }
        answer(200, SESSION)

        runBlocking { restarted.checkSession(server) }

        assertEquals(AccountState.SignedIn(SignedInUser("u1", "Anna Petrova", setOf("scan.resolve"))), restarted.state.value)
    }

    @Test
    fun `signed out, the session check notices a revoked phone, and nothing else`() {
        pair()
        answer(401, error("UNAUTHENTICATED"))
        answer(401, error("DEVICE_NOT_PAIRED"))

        runBlocking { account.checkSession(server) }
        assertEquals(AccountState.SignedOut(), account.state.value)

        runBlocking { account.checkSession(server) }
        assertEquals(AccountState.Unpaired(revoked = true), account.state.value)
    }

    @Test
    fun `forgetting goes on past a step that fails, and the next start forgets what stayed`() {
        signIn()
        slots.failing = true

        runBlocking { account.forget(null) }

        assertEquals(AccountState.Unpaired(), account.state.value)
        assertNull(servers.server)
        assertEquals(1, cacheWipes)
        slots.failing = false
        assertNull(runBlocking { newAccount().load() })
        assertEquals(emptyMap<String, String>(), slots.values)
    }

    @Test
    fun `a phone that starts signed out holds no cache, and one signed in keeps it`() {
        signIn()
        runBlocking { newAccount().load() }
        assertEquals(0, cacheWipes)

        // A session token that no longer opens ended its session.
        slots.values["session_token"] = "not base64!"
        runBlocking { newAccount().load() }

        assertEquals(1, cacheWipes)
    }

    @Test
    fun `forgetting the server keeps nothing, and ends the session on the server`() {
        signIn()
        answer(204, "")

        runBlocking { account.forget(server) }

        assertEquals(AccountState.Unpaired(), account.state.value)
        assertNothingKept()
        assertEquals(TOKEN, mock.takeRequest().headers[SESSION_HEADER])
    }

    @Test
    fun `only a user the server lets look codes up may scan, once the server has said who it is`() {
        assertTrue(AccountState.SignedIn(SignedInUser("u1", "Anna Petrova", setOf("devices.manage", "scan.resolve"))).mayScan)
        assertFalse(AccountState.SignedIn(SignedInUser("u1", "Anna Petrova", setOf("devices.manage"))).mayScan)
        assertFalse(AccountState.SignedIn(user = null).mayScan)
    }

    private fun newAccount() =
        Account(
            servers,
            secrets,
            wipeCache = { cacheWipes++ },
            dropUploads = {
                queueDrops++
                queued.also { queued = 0 }
            },
            io = Dispatchers.Unconfined,
        )

    /** What Android's Keystore throws while its daemon restarts and the daemon's binder is null. */
    private fun daemonRestarting() =
        NullPointerException(
            "Attempt to invoke interface method 'android.os.IBinder android.os.IInterface.asBinder()' on a null object reference",
        )

    private fun pair() {
        answer(200, PAIRED)
        assertEquals(AccountOutcome.Done, runBlocking { account.pair(server, paired, "ABCD-EFGH", "Pixel 7") })
        mock.takeRequest()
    }

    private fun signIn() {
        pair()
        answer(200, SIGNED_IN)
        assertEquals(AccountOutcome.Done, runBlocking { account.signIn(server, "anna", "secret") })
        mock.takeRequest()
    }

    private fun assertNothingKept() {
        assertNull(secrets.credential)
        assertNull(secrets.sessionToken)
        assertNull(servers.server)
    }

    private fun answer(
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

    private fun error(code: String) = """{"error":{"code":"$code","message":"Refused"}}"""

    private companion object {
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
