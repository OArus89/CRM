package ru.motoservice.crm.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonPrimitive
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import ru.motoservice.crm.R
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.account.DeviceSecrets
import ru.motoservice.crm.account.FakeCipher
import ru.motoservice.crm.account.MemoryNotices
import ru.motoservice.crm.account.MemoryServers
import ru.motoservice.crm.account.MemorySlots
import ru.motoservice.crm.account.MockServer
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.uploads.ANNA
import ru.motoservice.crm.uploads.BORIS
import ru.motoservice.crm.uploads.FakeScheduler
import ru.motoservice.crm.uploads.UploadQueue
import ru.motoservice.crm.uploads.UploadRequest
import ru.motoservice.crm.uploads.UploadSessions
import ru.motoservice.crm.uploads.UploadStore
import ru.motoservice.crm.vehicles.answer
import java.io.File
import java.nio.file.Files
import java.util.concurrent.TimeUnit

/**
 * Signing out while the user's unsent records wait, and signing in after they waited too long
 * (docs/modules/work-orders.md, App).
 */
class SignOutTest {
    private val mock = MockWebServer()
    private val directory = Files.createTempDirectory("uploads").toFile()
    private val store = UploadStore(directory, FakeCipher())
    private val servers = MemoryServers()
    private val secrets = DeviceSecrets(MemorySlots(), FakeCipher())
    private val account =
        Account(servers, secrets, wipeCache = {}, dropUploads = store::dropAll, notices = MemoryNotices(), io = Dispatchers.Unconfined)
    private var now = T0
    private val sessions = UploadSessions(store, account, FakeScheduler()) { now }
    private val queue = UploadQueue(store, account, FakeScheduler())
    private val jobs = SupervisorJob()
    private val controls =
        SessionControls(CoroutineScope(Dispatchers.Unconfined + jobs), account, { MockServer(mock) }, sessions, onSecretsRead = {})

    @Before
    fun start() {
        mock.start()
        servers.server = PairedServer(byteArrayOf(1, 2, 3), 8443, listOf("192.168.1.10"))
        secrets.saveCredential("device-credential-1")
        runBlocking { account.load() }
    }

    @After
    fun stop() {
        mock.close()
        directory.deleteRecursively()
    }

    @Test
    fun `with records waiting, signing out asks first, and keeping them signs out and keeps them`() {
        signIn(ANNA)
        queue(2)

        controls.signOut()

        assertEquals(SessionState(confirm = SignOutConfirm.Keep(2)), controls.state.value)
        assertEquals(ANNA, signedIn())
        answer(204, "")
        controls.keepAndSignOut()
        settle()
        assertEquals(AccountState.SignedOut(), account.state.value)
        assertEquals(SessionState(), controls.state.value)
        assertEquals(2, store.read().items.size)
    }

    @Test
    fun `deleting asks once more, then deletes the user's records, and only theirs, before signing out`() {
        signIn(BORIS)
        queue(1)
        signOut()
        signIn(ANNA)
        queue(3)

        controls.signOut()
        controls.deleteAndSignOut()

        assertEquals(SessionState(confirm = SignOutConfirm.Delete(3)), controls.state.value)
        answer(204, "")
        controls.confirmDelete()
        settle()
        assertEquals(AccountState.SignedOut(), account.state.value)
        assertEquals(listOf(BORIS), store.read().items.map { it.owner })
    }

    @Test
    fun `cancelling keeps the user signed in with their records`() {
        signIn(ANNA)
        queue(1)

        controls.signOut()
        controls.deleteAndSignOut()
        controls.cancelSignOut()

        assertEquals(SessionState(), controls.state.value)
        assertEquals(ANNA, signedIn())
        assertEquals(1, store.read().items.size)
    }

    @Test
    fun `when the phone can't delete the records, the user stays signed in with them, and is told`() {
        signIn(BORIS)
        queue(1)
        signOut()
        signIn(ANNA)
        queue(1)
        // Where the queue, with Boris's record left, is written first, a directory: the write fails.
        File(directory, "queue.json.next").mkdir()

        controls.signOut()
        controls.deleteAndSignOut()
        controls.confirmDelete()
        settle()

        assertEquals(SessionState(notice = Notice.Text(R.string.uploads_not_changed)), controls.state.value)
        assertEquals(ANNA, signedIn())
        assertEquals(listOf(BORIS, ANNA), store.read().items.map { it.owner })
    }

    @Test
    fun `without records, signing out asks nothing`() {
        signIn(ANNA)
        answer(204, "")

        controls.signOut()
        settle()

        assertEquals(AccountState.SignedOut(), account.state.value)
        assertNull(controls.state.value.confirm)
    }

    @Test
    fun `signing in after the records waited more than seven days says they were deleted, once`() {
        signIn(ANNA)
        queue(1)
        answer(204, "")
        controls.keepAndSignOut()
        settle()
        runBlocking { sessions.settle() }
        now += TimeUnit.DAYS.toMillis(8)
        runBlocking { sessions.settle() }

        assertEquals(Notice.Text(R.string.uploads_expired), signIn(ANNA))
        signOut()
        assertNull(signIn(ANNA))
    }

    /** Signs [user] in through the form, and returns what it then says. */
    private fun signIn(user: String): Notice? {
        val signedIn = """"user":{"id":"$user","login":"$user","displayName":"User $user"},"permissions":[]"""
        mock.answer(200, """{$signedIn,"expiresAt":2,"token":"t-$user"}""")
        controls.signIn(user, "secret")
        settle()
        assertEquals(user, signedIn())
        return controls.state.value.notice
    }

    private fun signOut() {
        answer(204, "")
        controls.keepAndSignOut()
        settle()
        runBlocking { sessions.settle() }
    }

    private fun queue(count: Int) =
        repeat(count) { index ->
            val request = UploadRequest("work_order.comment", "work_order:1", "Comment $index", "POST", listOf("api"), JsonPrimitive(index))
            runBlocking { queue.enqueue(request) }
        }

    private fun answer(
        code: Int,
        body: String,
    ) = mock.answer(code, body)

    private fun signedIn(): String? = (account.state.value as? AccountState.SignedIn)?.user?.id

    private fun settle() = runBlocking { withTimeout(TIMEOUT_MILLIS) { jobs.children.toList().joinAll() } }

    private companion object {
        const val T0 = 1_800_000_000_000L
        const val TIMEOUT_MILLIS = 5_000L
    }
}
