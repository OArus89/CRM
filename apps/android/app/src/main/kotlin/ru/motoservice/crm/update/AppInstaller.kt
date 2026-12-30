package ru.motoservice.crm.update

import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentSender
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.annotation.StringRes
import androidx.core.content.IntentCompat
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import ru.motoservice.crm.R
import java.io.File
import java.io.IOException

/** What Android's installer reported about a session this app committed. */
sealed interface InstallEvent {
    val sessionId: Int

    /** Android needs the person to confirm: [confirmation] opens its dialog. */
    data class NeedsConfirmation(
        override val sessionId: Int,
        val confirmation: Intent,
    ) : InstallEvent

    /** The session ended with [status], one of [PackageInstaller]'s `STATUS_` codes. */
    data class Finished(
        override val sessionId: Int,
        val status: Int,
    ) : InstallEvent
}

/**
 * Installs the app's updates with Android's package installer (architecture §8, Clients), in a
 * session restricted to this app's package. Android installs it only after the person confirms,
 * only with the installed app's signing key, and only with a higher version code. It stops this
 * app to replace it, so on success no report reaches the old process.
 */
class AppInstaller(
    private val context: Context,
) {
    private val installer: PackageInstaller get() = context.packageManager.packageInstaller

    /** Whether the person lets this app install apps (Android's «install unknown apps» setting). */
    fun mayInstall(): Boolean = context.packageManager.canRequestPackageInstalls()

    /** Whether Android still has session [sessionId]: it drops a session once the session ends. */
    fun isAlive(sessionId: Int): Boolean = installer.getSessionInfo(sessionId) != null

    /**
     * Copies [apk] into a new session, and returns the session's ID for [commit]. First it gives up
     * this app's other sessions: one update at a time, and an earlier attempt may have left one,
     * such as one whose process died, or one whose dialog the person closed.
     */
    fun stage(apk: File): Int {
        installer.mySessions.forEach { abandon(it.sessionId) }
        val params =
            PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                setAppPackageName(context.packageName)
                setSize(apk.length())
            }
        val id = installerCall { installer.createSession(params) }
        abandoningOnFailure(id) { write(id, apk) }
        return id
    }

    private fun write(
        sessionId: Int,
        apk: File,
    ) = installer.openSession(sessionId).use { session ->
        session.openWrite(SESSION_FILE, 0, apk.length()).use { out ->
            apk.inputStream().use { it.copyTo(out) }
            session.fsync(out)
        }
    }

    /** Hands the staged session to Android; [InstallStatusReceiver] gets what happens to it. */
    fun commit(sessionId: Int) =
        abandoningOnFailure(sessionId) {
            installer.openSession(sessionId).use { it.commit(statusReceiver(sessionId)) }
        }

    private inline fun <T> abandoningOnFailure(
        sessionId: Int,
        block: () -> T,
    ): T =
        try {
            installerCall(block)
        } catch (error: IOException) {
            abandon(sessionId)
            throw error
        }

    private fun abandon(sessionId: Int) {
        try {
            installer.abandonSession(sessionId)
        } catch (ignored: SecurityException) {
            // Already ended: nothing to give up.
        } catch (ignored: IllegalStateException) {
            // Being installed: too late to give up.
        }
    }

    private fun statusReceiver(sessionId: Int): IntentSender {
        val intent = Intent(context, InstallStatusReceiver::class.java)
        // Android writes the outcome into the intent, so it must stay mutable, which API 31 and
        // later make explicit.
        val mutable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        return PendingIntent.getBroadcast(context, sessionId, intent, PendingIntent.FLAG_UPDATE_CURRENT or mutable).intentSender
    }

    companion object {
        private const val SESSION_FILE = "motoservice.apk"
        private val mutableEvents = MutableSharedFlow<InstallEvent>(extraBufferCapacity = 8)

        /** What Android reports about committed sessions, as [InstallStatusReceiver] gets it. */
        val events: SharedFlow<InstallEvent> = mutableEvents.asSharedFlow()

        internal fun report(event: InstallEvent) {
            mutableEvents.tryEmit(event)
        }
    }
}

/**
 * Runs a call into Android's installer. Besides [IOException], it throws [SecurityException] and
 * [IllegalStateException] for a session given up meanwhile or refused by a policy, and
 * [IllegalArgumentException]: those become an [IOException] too, the one failure callers handle.
 */
private inline fun <T> installerCall(block: () -> T): T {
    val failure =
        try {
            return block()
        } catch (error: SecurityException) {
            error
        } catch (error: IllegalStateException) {
            error
        } catch (error: IllegalArgumentException) {
            error
        }
    throw IOException(failure)
}

/**
 * Opens Android's settings screen where the person lets this app install apps, or else the app's
 * own settings, since some phones lack the first. False when neither opens.
 */
fun openInstallPermissionSettings(context: Context): Boolean {
    val app = Uri.fromParts("package", context.packageName, null)
    return listOf(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Settings.ACTION_APPLICATION_DETAILS_SETTINGS).any { action ->
        try {
            context.startActivity(Intent(action, app))
            true
        } catch (ignored: ActivityNotFoundException) {
            false
        }
    }
}

/** Why the update didn't install, for a session that ended with [status]; null when it did. */
@StringRes
fun installFailure(status: Int): Int? =
    when (status) {
        PackageInstaller.STATUS_SUCCESS -> null
        PackageInstaller.STATUS_FAILURE_ABORTED -> R.string.update_cancelled
        // Mostly another signing key: Android refuses to replace the app with it.
        PackageInstaller.STATUS_FAILURE_CONFLICT -> R.string.update_failed_conflict
        PackageInstaller.STATUS_FAILURE_STORAGE -> R.string.update_failed_storage
        PackageInstaller.STATUS_FAILURE_BLOCKED -> R.string.update_failed_blocked
        else -> R.string.update_failed
    }

/** Gets Android's reports on this app's install sessions. Not exported: only Android sends them. */
class InstallStatusReceiver : BroadcastReceiver() {
    override fun onReceive(
        context: Context,
        intent: Intent,
    ) {
        val sessionId = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val confirmation = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
        val event =
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION && confirmation != null) {
                InstallEvent.NeedsConfirmation(sessionId, confirmation)
            } else {
                Log.i(TAG, "Session $sessionId: status $status, ${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}")
                InstallEvent.Finished(sessionId, status)
            }
        AppInstaller.report(event)
    }

    private companion object {
        const val TAG = "AppUpdate"
    }
}
