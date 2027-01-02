package ru.motoservice.crm.account

import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import ru.motoservice.crm.api.ApiException

/**
 * The account as the upload queue needs it (architecture §13): whose session the phone keeps after
 * a restart, what it has yet to say when a worker learned it with no screen open, a password to
 * change first for the session it was said of, and no pairing kept over an old queue.
 */
class AccountQueueTest : AccountTestBase() {
    /**
     * The phone keeps whose session it keeps, so that after a restart it knows whose records are
     * whose before the server says who is signed in, off the workshop's network too (#168).
     */
    @Test
    fun `after a restart the phone knows whose session it keeps, and forgets it with the session`() {
        signIn()

        val restarted = newAccount()
        runBlocking { restarted.load() }
        assertEquals(AccountState.SignedIn(user = null, userId = "u1"), restarted.state.value)

        // What the Keystore fails to open of it reads as unknown for now: the rest of the session stays.
        cipher.failingOnce += "session_user"
        val unsure = newAccount()
        runBlocking { unsure.load() }
        assertEquals(AccountState.SignedIn(user = null, userId = null), unsure.state.value)
        assertEquals("u1", secrets.sessionUser)

        answer(204, "")
        runBlocking { restarted.signOut(server) }
        assertNull(secrets.sessionUser)
    }

    /**
     * What a worker learns while no screen is open, such as a revocation, outlives its process, and
     * the next screen says it, once: a fresh read of the account, in that process or a new one, says
     * it until a screen has shown it, and never after.
     */
    @Test
    fun `a revocation found while no screen was open shows on the next screen, once`() {
        signIn()
        queued = 3
        // A worker's request, in a process with no screen.
        answer(401, error("DEVICE_NOT_PAIRED"))
        assertThrows(ApiException::class.java) { runBlocking { account.call(server) { it.getSession() } } }

        // The app's next screen reads the account afresh, in the same process or another.
        runBlocking { account.load() }
        val revoked = AccountState.Unpaired(revoked = true, droppedUploads = 3)
        assertEquals(revoked, account.state.value)
        val restarted = newAccount()
        runBlocking { restarted.load() }
        assertEquals(revoked, restarted.state.value)

        runBlocking { restarted.noticeShown() }

        runBlocking { account.load() }
        assertEquals(AccountState.Unpaired(), account.state.value)
        assertEquals(AccountState.Unpaired(), newAccount().also { runBlocking { it.load() } }.state.value)
    }

    @Test
    fun `an ended session or records dropped at a start show on the next screen, once`() {
        signIn()
        answer(401, error("UNAUTHENTICATED"))
        assertThrows(ApiException::class.java) { runBlocking { account.call(server) { it.getSession() } } }

        val ended = newAccount()
        runBlocking { ended.load() }
        assertEquals(AccountState.SignedOut(sessionEnded = true), ended.state.value)
        runBlocking { ended.noticeShown() }
        assertEquals(AccountState.SignedOut(), newAccount().also { runBlocking { it.load() } }.state.value)

        // The pairing found unreadable at a start, by a worker: the queue went then, and the screen after says so.
        cipher.lostKey = true
        queued = 2
        runBlocking { newAccount().load() }
        val next = newAccount()
        runBlocking { next.load() }
        assertEquals(AccountState.Unpaired(droppedUploads = 2), next.state.value)
        runBlocking { next.noticeShown() }
        assertEquals(AccountState.Unpaired(), newAccount().also { runBlocking { it.load() } }.state.value)
    }

    @Test
    fun `what a screen hasn't shown yet stays, and pairing anew or signing in leaves nothing to say`() {
        signIn()
        answer(401, error("UNAUTHENTICATED"))
        assertThrows(ApiException::class.java) { runBlocking { account.call(server) { it.getSession() } } }
        // Read afresh, the account still says it: only a screen that showed it has it go.
        runBlocking { account.load() }
        assertEquals(AccountNotice(sessionEnded = true), notices.notice)

        answer(200, SIGNED_IN)
        runBlocking { account.signIn(server, "anna", "secret") }

        assertNull(notices.notice)
        answer(401, error("DEVICE_NOT_PAIRED"))
        assertThrows(ApiException::class.java) { runBlocking { account.call(server) { it.getSession() } } }
        assertEquals(AccountNotice(revoked = true), notices.notice)
        pair()
        assertNull(notices.notice)
    }

    /**
     * A 403 PASSWORD_CHANGE_REQUIRED pauses the session it answered, as a 401 ends only the session it
     * answered: one that comes after the user signed in anew pauses nothing.
     */
    @Test
    fun `an answer that the password must change holds only for the session it came for`() {
        signIn()
        val held = HeldServer()

        runBlocking {
            val late = async { runCatching { account.callAs("u1") { headers -> held.call(headers) { it.getSession() } } } }
            held.sent.await()
            answer(204, "")
            account.signOut(server)
            answer(200, SIGNED_IN.replace(TOKEN, "session-token-2"))
            account.signIn(server, "anna", "secret")
            held.refusal.complete(ApiException(403, ApiException.PASSWORD_CHANGE_REQUIRED, "Change the password first"))
            late.await()
        }

        assertFalse(account.mustChangePassword())
        answer(403, error("PASSWORD_CHANGE_REQUIRED"))
        assertThrows(ApiException::class.java) { runBlocking { account.call(server) { it.getSession() } } }
        assertTrue(account.mustChangePassword())
        account.passwordChanged()
        assertFalse(account.mustChangePassword())

        // A new session ends it too.
        answer(403, error("PASSWORD_CHANGE_REQUIRED"))
        assertThrows(ApiException::class.java) { runBlocking { account.call(server) { it.getSession() } } }
        answer(204, "")
        runBlocking { account.signOut(server) }
        assertFalse(account.mustChangePassword())
        answer(200, SIGNED_IN)
        runBlocking { account.signIn(server, "anna", "secret") }
        assertFalse(account.mustChangePassword())
    }

    @Test
    fun `a pairing whose old queue the phone can't drop isn't kept`() {
        queued = 2
        dropFails = true
        answer(200, PAIRED)

        assertEquals(AccountOutcome.NotKept, runBlocking { account.pair(server, paired, "ABCD-EFGH", "Pixel 7") })

        assertNothingKept()
        assertEquals(2, queued)
        dropFails = false
        pair()
        assertEquals(0, queued)
    }
}
