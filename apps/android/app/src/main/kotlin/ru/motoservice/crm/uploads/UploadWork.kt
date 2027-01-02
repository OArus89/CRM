package ru.motoservice.crm.uploads

import android.content.Context
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import ru.motoservice.crm.appGraph
import java.util.concurrent.TimeUnit

/*
 * The upload queue in WorkManager (architecture §13): it sends in the background, and again, with
 * backoff, while something waits, and it deletes what waited too long, even while the app is closed.
 *
 * The sending waits for any network ([anyNetwork]), and never for one that reaches the internet,
 * which the workshop's Wi-Fi may not. While the process lives, a network that comes back starts it
 * at once too ([PairedUploadLink.watch]).
 */

/** Sends the upload queue, as [UploadSender] does. */
class UploadWorker(
    context: Context,
    params: WorkerParameters,
    private val send: suspend () -> SendResult,
) : CoroutineWorker(context, params) {
    /** How WorkManager makes it: with the app's upload queue. */
    constructor(context: Context, params: WorkerParameters) : this(context, params, { appGraph(context).sendUploads() })

    override suspend fun doWork(): Result =
        when (send()) {
            SendResult.DONE -> Result.success()
            SendResult.RETRY -> Result.retry()
        }
}

/** Deletes the items of users signed out for [KEEP_MILLIS], as [UploadSessions.settle] does. */
class UploadExpiryWorker(
    context: Context,
    params: WorkerParameters,
    private val expire: suspend () -> Unit,
) : CoroutineWorker(context, params) {
    /** How WorkManager makes it: with the app's upload queue. */
    constructor(context: Context, params: WorkerParameters) : this(context, params, { appGraph(context).expireUploads() })

    override suspend fun doWork(): Result {
        expire()
        return Result.success()
    }
}

/**
 * Has WorkManager run the upload queue's work: one sending at a time, and one deletion, at the time
 * the next items expire. [running] asks a run under way to look at the queue once more instead.
 */
class WorkUploadScheduler(
    private val workManager: WorkManager,
    private val running: () -> Boolean,
    private val clock: () -> Long = System::currentTimeMillis,
) : UploadScheduler {
    override fun sendNow() {
        if (running()) return
        val request =
            OneTimeWorkRequestBuilder<UploadWorker>()
                .setConstraints(anyNetwork())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, BACKOFF_SECONDS, TimeUnit.SECONDS)
                .build()
        // What waits for a backoff goes now, since something new may go.
        workManager.enqueueUniqueWork(SEND, ExistingWorkPolicy.REPLACE, request)
    }

    override fun expireAt(time: Long?) {
        if (time == null) {
            workManager.cancelUniqueWork(EXPIRE)
            return
        }
        val request =
            OneTimeWorkRequestBuilder<UploadExpiryWorker>()
                .setInitialDelay((time - clock()).coerceAtLeast(0), TimeUnit.MILLISECONDS)
                .build()
        workManager.enqueueUniqueWork(EXPIRE, ExistingWorkPolicy.REPLACE, request)
    }

    companion object {
        /** The unique work that sends the queue. */
        const val SEND = "uploads.send"

        /** The unique work that deletes what waited too long. */
        const val EXPIRE = "uploads.expire"

        /** The first wait after a run that left something waiting; each next one doubles, up to five hours. */
        val BACKOFF_SECONDS: Long = TimeUnit.MILLISECONDS.toSeconds(FIRST_BACKOFF_MILLIS)
    }
}

/**
 * Any network, the workshop's Wi-Fi without internet access too, and a VPN: on Android 9 and later,
 * WorkManager starts the sending once the phone has one, even when its process ended meanwhile.
 * Android 8 can only wait for a network that reaches the internet (validated): there the sending
 * waits for none, and the queue finds out, with backoff.
 */
fun anyNetwork(): Constraints =
    Constraints
        .Builder()
        .setRequiredNetworkRequest(
            NetworkRequest.Builder().removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build(),
            NetworkType.NOT_REQUIRED,
        ).build()
