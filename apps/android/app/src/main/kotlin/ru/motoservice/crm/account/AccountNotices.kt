package ru.motoservice.crm.account

import android.content.Context
import java.io.IOException

/**
 * What the phone has yet to tell its person about its account, as [AccountState.Unpaired] and
 * [AccountState.SignedOut] say it: that the owner revoked the phone, how many unsent records went
 * with the pairing, or that the session ended. It is kept ([NoticeStore]) until a screen has shown
 * it ([Account.noticeShown]), so that what a worker learns while no screen is open, in a process that
 * may end before one opens, still shows, and only once. Flags and a count: nothing about anyone.
 */
data class AccountNotice(
    val revoked: Boolean = false,
    val droppedUploads: Int = 0,
    val sessionEnded: Boolean = false,
)

/** Where the phone keeps the [AccountNotice] it has yet to show. */
interface NoticeStore {
    /** The notice the phone has yet to show; null when it has none. */
    fun read(): AccountNotice?

    /**
     * Keeps [notice], or forgets the one kept for null, before it returns.
     *
     * @throws IOException when it can't.
     */
    fun write(notice: AccountNotice?)
}

/** The notice in the app's private preferences, which never leave the phone (backup_rules.xml): in the clear, as it names no one. */
class PreferenceNotices(
    context: Context,
) : NoticeStore {
    private val preferences = context.getSharedPreferences("account_notice", Context.MODE_PRIVATE)

    override fun read(): AccountNotice? =
        if (preferences.contains(REVOKED)) {
            AccountNotice(preferences.getBoolean(REVOKED, false), preferences.getInt(DROPPED, 0), preferences.getBoolean(ENDED, false))
        } else {
            null
        }

    override fun write(notice: AccountNotice?) {
        val editor = preferences.edit().clear()
        if (notice != null) {
            editor.putBoolean(REVOKED, notice.revoked).putInt(DROPPED, notice.droppedUploads).putBoolean(ENDED, notice.sessionEnded)
        }
        if (!editor.commit()) throw IOException("The phone didn't keep what it has yet to say")
    }

    private companion object {
        const val REVOKED = "revoked"
        const val DROPPED = "dropped_uploads"
        const val ENDED = "session_ended"
    }
}

/** What [state] has yet to say, once shown; null when it says nothing. */
internal fun noticeOf(state: AccountState): AccountNotice? =
    when {
        state is AccountState.Unpaired && (state.revoked || state.droppedUploads > 0) -> AccountNotice(state.revoked, state.droppedUploads)
        state is AccountState.SignedOut && state.sessionEnded -> AccountNotice(sessionEnded = true)
        else -> null
    }
