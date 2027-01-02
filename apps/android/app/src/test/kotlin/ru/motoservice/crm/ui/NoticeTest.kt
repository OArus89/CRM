package ru.motoservice.crm.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test
import ru.motoservice.crm.R
import ru.motoservice.crm.account.AccountOutcome
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.account.SignedInUser
import ru.motoservice.crm.pairing.PairedServer

class NoticeTest {
    private val server = PairedServer(byteArrayOf(1, 2, 3), 8443, listOf("192.168.1.10"))

    @Test
    fun `says why pairing failed, and how long to wait after too many attempts`() {
        assertEquals(Notice.Text(R.string.pairing_done), pairingNotice(AccountOutcome.Done))
        assertEquals(Notice.Text(R.string.pairing_invalid_code), pairingNotice(AccountOutcome.Refused("INVALID_PAIRING_CODE")))
        assertEquals(Notice.Text(R.string.pairing_wrong_kind), pairingNotice(AccountOutcome.Refused("WRONG_DEVICE_KIND")))
        assertEquals(
            Notice.Wait(R.plurals.pairing_rate_limited, 10),
            pairingNotice(AccountOutcome.Refused("RATE_LIMITED", retryAfterSeconds = 600)),
        )
        assertEquals(Notice.Text(R.string.pairing_server_error), pairingNotice(AccountOutcome.Refused("INTERNAL")))
        assertEquals(Notice.Text(R.string.pairing_unreachable), pairingNotice(AccountOutcome.Unreachable))
        assertEquals(Notice.Text(R.string.pairing_not_kept), pairingNotice(AccountOutcome.NotKept))
    }

    @Test
    fun `says why signing in failed, but nothing once the phone turns out revoked, which Home says`() {
        assertNull(signInNotice(AccountOutcome.Done))
        assertEquals(Notice.Text(R.string.sign_in_wrong), signInNotice(AccountOutcome.Refused("INVALID_CREDENTIALS")))
        assertEquals(
            Notice.Wait(R.plurals.sign_in_rate_limited, 2),
            signInNotice(AccountOutcome.Refused("RATE_LIMITED", retryAfterSeconds = 61)),
        )
        assertNull(signInNotice(AccountOutcome.Refused("DEVICE_NOT_PAIRED")))
        assertEquals(Notice.Text(R.string.server_safe_mode), signInNotice(AccountOutcome.Refused("SAFE_MODE")))
        assertEquals(Notice.Text(R.string.sign_in_failed, "INTERNAL"), signInNotice(AccountOutcome.Refused("INTERNAL")))
        assertEquals(Notice.Text(R.string.sign_in_unreachable), signInNotice(AccountOutcome.Unreachable))
        assertEquals(Notice.Text(R.string.sign_in_not_kept), signInNotice(AccountOutcome.NotKept))
    }

    @Test
    fun `only a refused or used-up code sends the person back for a new one`() {
        val newCode =
            listOf(AccountOutcome.Refused("INVALID_PAIRING_CODE"), AccountOutcome.Refused("WRONG_DEVICE_KIND"), AccountOutcome.NotKept)
        val tryAgain =
            listOf(
                AccountOutcome.Unreachable,
                AccountOutcome.Refused("RATE_LIMITED", retryAfterSeconds = 60),
                AccountOutcome.Refused("INTERNAL"),
            )

        assertEquals(List(3) { true }, newCode.map(::pairingNeedsNewCode))
        assertEquals(List(3) { false }, tryAgain.map(::pairingNeedsNewCode))
    }

    @Test
    fun `scanning ends with the session, whatever ended it`() {
        val scanning = UiState(loaded = true, screen = Screen.CodeScanner, account = signedIn, server = server)

        val signedOut = scanning.withAccount(AccountState.SignedOut())

        assertEquals(Screen.Home, signedOut.screen)
        assertNull(signedOut.notice)
        assertEquals(Screen.CodeScanner, scanning.withAccount(signedIn.copy(user = null)).screen)
    }

    @Test
    fun `waits whole minutes, rounded up, and a minute when the server didn't say`() {
        assertEquals(listOf(1L, 1L, 1L, 2L, 15L), listOf(null, 0L, 60L, 61L, 900L).map(::minutesToWait))
    }

    @Test
    fun `a revoked phone shows Home, which says so, and no server`() {
        val scanning = UiState(loaded = true, screen = Screen.CodeScanner, account = signedIn, server = server)

        val revoked = scanning.withAccount(AccountState.Unpaired(revoked = true))

        assertEquals(Screen.Home, revoked.screen)
        assertEquals(Notice.Text(R.string.account_revoked), revoked.notice)
        assertNull(revoked.server)
        assertEquals(AccountState.Unpaired(revoked = true), revoked.account)
    }

    @Test
    fun `with the pairing went every user's unsent records, which Home counts`() {
        val revoked = AccountState.Unpaired(revoked = true, droppedUploads = 1_250)
        val lost = AccountState.Unpaired(droppedUploads = 2)

        assertEquals(Notice.Text(R.string.account_revoked_uploads, "1\u00A0250"), accountNotice(revoked))
        assertEquals(Notice.Text(R.string.account_unpaired_uploads, "2"), accountNotice(lost))
        assertEquals(Screen.Home, UiState(loaded = true, screen = Screen.Uploads, account = signedIn).withAccount(lost).screen)
        // Disconnected by its user, who was asked first, the phone says nothing.
        assertNull(accountNotice(AccountState.Unpaired()))
    }

    @Test
    fun `the list of unsent records ends with the session`() {
        val uploads = UiState(loaded = true, screen = Screen.Uploads, account = signedIn, server = server)

        assertEquals(Screen.Home, uploads.withAccount(AccountState.SignedOut()).screen)
        assertEquals(Screen.Uploads, uploads.withAccount(signedIn).screen)
    }

    @Test
    fun `an ended session shows Home, which says so, and keeps the server`() {
        val scanning = UiState(loaded = true, screen = Screen.CodeScanner, account = signedIn, server = server)

        val ended = scanning.withAccount(AccountState.SignedOut(sessionEnded = true))

        assertEquals(Screen.Home, ended.screen)
        assertEquals(Notice.Text(R.string.account_session_ended), ended.notice)
        assertSame(server, ended.server)
    }

    @Test
    fun `a phone that failed to read its secrets shows Home with its server, to restart or to disconnect`() {
        val starting = UiState(server = server)

        val unreadable = starting.withAccount(AccountState.SecretsUnavailable)

        assertEquals(Screen.Home, unreadable.screen)
        assertEquals(AccountState.SecretsUnavailable, unreadable.account)
        assertSame(server, unreadable.server)
        assertNull(unreadable.notice)
        assertNull(unreadable.permissions)
        // Disconnecting forgets the server.
        assertNull(unreadable.withAccount(AccountState.Unpaired()).server)
    }

    @Test
    fun `signing in clears what Home said, and signing out or forgetting the server stays where it is`() {
        val paired =
            UiState(loaded = true, account = AccountState.SignedOut(), server = server, notice = Notice.Text(R.string.pairing_done))

        assertNull(paired.withAccount(signedIn).notice)
        val signedOut = paired.copy(notice = null, account = signedIn).withAccount(AccountState.SignedOut())
        assertEquals(paired.copy(notice = null), signedOut)
        val forgotten = paired.copy(notice = null).withAccount(AccountState.Unpaired())
        assertEquals(Screen.Home, forgotten.screen)
        assertNull(forgotten.notice)
        assertNull(forgotten.server)
    }

    private companion object {
        val signedIn = AccountState.SignedIn(SignedInUser("u1", "Anna Petrova", setOf("scan.resolve")))
    }
}
