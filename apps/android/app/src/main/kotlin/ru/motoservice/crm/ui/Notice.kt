package ru.motoservice.crm.ui

import androidx.annotation.PluralsRes
import androidx.annotation.StringRes
import ru.motoservice.crm.R
import ru.motoservice.crm.account.AccountOutcome
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.api.ApiException
import ru.motoservice.crm.server.PairingResult

/** A message for the person holding the phone. */
sealed interface Notice {
    /** The string [id], filled with [argument] if it takes one. */
    data class Text(
        @StringRes val id: Int,
        val argument: String? = null,
    ) : Notice

    /** The plural [id], for a wait of [minutes]. */
    data class Wait(
        @PluralsRes val id: Int,
        val minutes: Long,
    ) : Notice
}

/**
 * Why Home shows on its own: the owner revoked the phone, its pairing no longer opened, or the
 * server ended the session. With the pairing went every user's unsent records, which it counts.
 */
fun accountNotice(account: AccountState): Notice? {
    val dropped = (account as? AccountState.Unpaired)?.droppedUploads?.takeIf { it > 0 }?.let { russianNumber(it.toLong()) }
    return when {
        account is AccountState.Unpaired && account.revoked ->
            if (dropped == null) Notice.Text(R.string.account_revoked) else Notice.Text(R.string.account_revoked_uploads, dropped)
        dropped != null -> Notice.Text(R.string.account_unpaired_uploads, dropped)
        account is AccountState.SignedOut && account.sessionEnded -> Notice.Text(R.string.account_session_ended)
        else -> null
    }
}

/** Why the first contact with the server a pairing QR code names failed; null if it didn't. */
fun contactNotice(result: PairingResult): Notice? =
    when (result) {
        is PairingResult.Paired -> null
        PairingResult.WrongCertificate -> Notice.Text(R.string.pairing_wrong_certificate)
        PairingResult.Unreachable -> Notice.Text(R.string.pairing_unreachable)
        is PairingResult.ServerError -> Notice.Text(R.string.pairing_server_error)
    }

/** What Home says once pairing ended. */
fun pairingNotice(outcome: AccountOutcome): Notice =
    when (outcome) {
        AccountOutcome.Done -> Notice.Text(R.string.pairing_done)
        AccountOutcome.Unreachable -> Notice.Text(R.string.pairing_unreachable)
        AccountOutcome.NotKept -> Notice.Text(R.string.pairing_not_kept)
        is AccountOutcome.Refused ->
            when (outcome.code) {
                ApiException.INVALID_PAIRING_CODE -> Notice.Text(R.string.pairing_invalid_code)
                ApiException.WRONG_DEVICE_KIND -> Notice.Text(R.string.pairing_wrong_kind)
                ApiException.RATE_LIMITED -> Notice.Wait(R.plurals.pairing_rate_limited, minutesToWait(outcome.retryAfterSeconds))
                else -> Notice.Text(R.string.pairing_server_error)
            }
    }

/**
 * Whether pairing failed so that only a new code from the owner helps: the code was refused, or the
 * server used it up for a pairing the phone couldn't keep. Home then shows, and says so.
 */
fun pairingNeedsNewCode(outcome: AccountOutcome): Boolean =
    outcome == AccountOutcome.NotKept ||
        (outcome is AccountOutcome.Refused && outcome.code in setOf(ApiException.INVALID_PAIRING_CODE, ApiException.WRONG_DEVICE_KIND))

/**
 * What the sign-in form says once signing in ended: nothing once signed in, nor once the phone
 * turned out to be revoked, which Home says instead.
 */
fun signInNotice(outcome: AccountOutcome): Notice? =
    when (outcome) {
        AccountOutcome.Done -> null
        AccountOutcome.Unreachable -> Notice.Text(R.string.sign_in_unreachable)
        AccountOutcome.NotKept -> Notice.Text(R.string.sign_in_not_kept)
        is AccountOutcome.Refused ->
            when (outcome.code) {
                ApiException.INVALID_CREDENTIALS -> Notice.Text(R.string.sign_in_wrong)
                ApiException.RATE_LIMITED -> Notice.Wait(R.plurals.sign_in_rate_limited, minutesToWait(outcome.retryAfterSeconds))
                ApiException.DEVICE_NOT_PAIRED -> null
                ApiException.SAFE_MODE -> Notice.Text(R.string.server_safe_mode)
                else -> Notice.Text(R.string.sign_in_failed, outcome.code)
            }
    }

/** Whole minutes in [seconds], rounded up and at least one; a minute when the server didn't say. */
fun minutesToWait(seconds: Long?): Long = maxOf(1, ((seconds ?: 0) + SECONDS_PER_MINUTE - 1) / SECONDS_PER_MINUTE)

private const val SECONDS_PER_MINUTE = 60L
