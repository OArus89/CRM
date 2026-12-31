package ru.motoservice.crm.update

import android.app.Application
import android.content.Intent
import androidx.annotation.StringRes
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ru.motoservice.crm.R
import ru.motoservice.crm.server.ServerConnection
import ru.motoservice.crm.server.isCertificateRefusal
import java.io.File
import java.io.IOException
import java.util.UUID

/** Where updating the app stands. */
sealed interface UpdateState {
    data object Idle : UpdateState

    /** The person must first let the app install apps, in Android's settings. */
    data object NeedsPermission : UpdateState

    /** [progress] is the share done, or null until the size is known. */
    data class Downloading(
        val progress: Float?,
    ) : UpdateState

    /** Android has the update, and is about to ask the person to confirm it. */
    data object Installing : UpdateState

    /** Android's confirmation dialog, for the screen to open once. */
    data class Confirming(
        val confirmation: Intent,
    ) : UpdateState

    /**
     * The dialog is open, or the person closed it without an answer, after which some Android
     * versions report nothing: [confirmation] opens it again.
     */
    data class AwaitingConfirmation(
        val confirmation: Intent,
    ) : UpdateState

    data class Failed(
        @StringRes val reason: Int,
    ) : UpdateState
}

/**
 * Updates the app from the paired server (architecture §8, Clients): downloads the APK the server
 * offers over its pinned TLS, checks it against the SHA-256 in meta, and hands it to Android's
 * installer. The view model owns it, and the home screen shows its [state].
 */
class AppUpdates(
    application: Application,
    private val scope: CoroutineScope,
    /** The paired server's connection, if the phone is paired. */
    private val connection: () -> ServerConnection?,
    /** The newer app the server offers, if any. */
    private val offer: () -> AppOffer?,
    /** Asks the server for its meta again, since it may have changed. */
    private val onServerChanged: () -> Unit,
) {
    private val downloads = File(application.cacheDir, DOWNLOAD_DIRECTORY)
    private val installer = AppInstaller(application)
    private val mutableState = MutableStateFlow<UpdateState>(UpdateState.Idle)
    val state: StateFlow<UpdateState> = mutableState.asStateFlow()
    private var updating: Job? = null

    /** The install session committed here, whose reports this waits for. */
    private var installSession: Int? = null

    init {
        scope.launch { AppInstaller.events.collect(::onInstallEvent) }
    }

    /** Downloads the app the server offers, and hands it to Android's installer, unless that is under way. */
    fun start() {
        if (updating?.isActive == true) return
        val connection = connection() ?: return
        val offer = offer() ?: return
        if (!installer.mayInstall()) {
            mutableState.value = UpdateState.NeedsPermission
            return
        }
        // A file of its own: a cancelled attempt's download may go on writing its file for a moment.
        val apk = File(downloads, "${UUID.randomUUID()}.apk")
        updating =
            scope.launch {
                try {
                    // What cancelled attempts, or a process that died, left behind.
                    withContext(Dispatchers.IO) { downloads.listFiles()?.forEach { it.delete() } }
                    if (download(connection, offer, apk)) install(apk)
                } finally {
                    // Staging copied it into the session.
                    withContext(NonCancellable + Dispatchers.IO) { apk.delete() }
                }
            }
    }

    /**
     * The app is in front again: if the person has just let it install apps, their update goes on;
     * if they closed Android's dialog, the session may have ended without a report.
     */
    fun onResume() {
        when (state.value) {
            UpdateState.NeedsPermission -> if (installer.mayInstall()) start()
            UpdateState.Installing, is UpdateState.AwaitingConfirmation -> forgetEndedSession()
            else -> Unit
        }
    }

    /** Whether the screen could open Android's confirmation dialog: then Android has the next word. */
    fun onConfirmation(shown: Boolean) =
        mutableState.update {
            when {
                it !is UpdateState.Confirming -> it
                shown -> UpdateState.AwaitingConfirmation(it.confirmation)
                else -> UpdateState.Failed(R.string.update_failed)
            }
        }

    /** Opens Android's dialog again, which the person closed without an answer. */
    fun confirmAgain() = mutableState.update { if (it is UpdateState.AwaitingConfirmation) UpdateState.Confirming(it.confirmation) else it }

    /** The phone has no settings screen where the person could let the app install apps. */
    fun onSettingsMissing() {
        mutableState.value = UpdateState.Failed(R.string.update_failed_blocked)
    }

    /** The phone left the server: whatever was under way stops. */
    fun cancel() {
        updating?.cancel()
        installSession = null
        mutableState.value = UpdateState.Idle
    }

    /** Downloads the offered app into [apk]. False, with the reason shown, when that fails. */
    private suspend fun download(
        connection: ServerConnection,
        offer: AppOffer,
        apk: File,
    ): Boolean {
        mutableState.value = UpdateState.Downloading(progress = null)
        val job = currentCoroutineContext().job
        return try {
            // From OkHttp's thread, which may still report a moment after a cancellation: in one
            // atomic step, so a report never overwrites the state a cancellation has just set.
            connection.downloadApp(offer, apk) { progress ->
                mutableState.update { if (job.isActive && it is UpdateState.Downloading) UpdateState.Downloading(progress) else it }
            }
            true
        } catch (error: IOException) {
            val reason = if (isCertificateRefusal(error)) R.string.update_failed_certificate else R.string.update_failed_network
            mutableState.value = UpdateState.Failed(reason)
            false
        } catch (ignored: AppNotSavedException) {
            mutableState.value = UpdateState.Failed(R.string.update_failed_saving)
            false
        } catch (error: AppDownloadException) {
            mutableState.value = UpdateState.Failed(downloadFailure(error))
            // The server may have updated since its meta was read.
            onServerChanged()
            false
        }
    }

    /** Hands [apk] to Android's installer, which asks the person to confirm. */
    private suspend fun install(apk: File) {
        try {
            val session = withContext(Dispatchers.IO) { installer.stage(apk) }
            // Before the commit, since Android may report on the session at once.
            installSession = session
            mutableState.value = UpdateState.Installing
            withContext(Dispatchers.IO) { installer.commit(session) }
        } catch (ignored: IOException) {
            installSession = null
            mutableState.value = UpdateState.Failed(R.string.update_failed)
        }
    }

    /**
     * A session that is gone has ended: if no report came, the update can start again. A report
     * that comes late still counts, since the session stays the one this waits for.
     */
    private fun forgetEndedSession() {
        val session = installSession ?: return
        scope.launch {
            if (withContext(Dispatchers.IO) { installer.isAlive(session) }) return@launch
            mutableState.update {
                val waiting = it == UpdateState.Installing || it is UpdateState.AwaitingConfirmation
                if (waiting && installSession == session) UpdateState.Idle else it
            }
        }
    }

    private fun onInstallEvent(event: InstallEvent) {
        if (event.sessionId != installSession) return
        when (event) {
            is InstallEvent.NeedsConfirmation -> {
                mutableState.value = UpdateState.Confirming(event.confirmation)
            }

            is InstallEvent.Finished -> {
                installSession = null
                mutableState.value = installFailure(event.status)?.let { UpdateState.Failed(it) } ?: UpdateState.Idle
            }
        }
    }

    companion object {
        /**
         * In the cache directory: a download lives only until it is staged. Wiping the cache when a
         * session ends leaves it.
         */
        const val DOWNLOAD_DIRECTORY = "update"
        private const val HTTP_TOO_MANY_REQUESTS = 429

        @StringRes
        private fun downloadFailure(error: AppDownloadException): Int =
            when {
                error !is AppUnavailableException -> R.string.update_failed_changed
                error.status == HTTP_TOO_MANY_REQUESTS -> R.string.update_failed_busy
                else -> R.string.update_failed_unavailable
            }
    }
}
