package ru.motoservice.crm.uploads

import android.content.Context
import android.net.NetworkCapabilities
import android.os.Build
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.Configuration
import androidx.work.Constraints
import androidx.work.ListenableWorker
import androidx.work.NetworkType
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * The upload queue's work in WorkManager (architecture §13): one sending at a time, run again with
 * backoff while something waits, and at once when asked; one deletion, at the time the next records
 * expire. The workers send and delete through fakes here: the queue itself is UploadsTest's.
 */
@RunWith(AndroidJUnit4::class)
class UploadWorkDeviceTest {
    private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext

    // What each run of the sending returns, in turn, and how many deletions ran.
    private val results = ConcurrentLinkedQueue<SendResult>()
    private val deletions = AtomicInteger()
    private lateinit var workManager: WorkManager

    @Before
    fun start() {
        val factory =
            object : WorkerFactory() {
                override fun createWorker(
                    appContext: Context,
                    workerClassName: String,
                    workerParameters: WorkerParameters,
                ): ListenableWorker? =
                    when (workerClassName) {
                        UploadWorker::class.java.name -> UploadWorker(appContext, workerParameters) { results.remove() }
                        UploadExpiryWorker::class.java.name ->
                            UploadExpiryWorker(appContext, workerParameters) { deletions.incrementAndGet() }
                        else -> null
                    }
            }
        val configuration =
            Configuration
                .Builder()
                .setExecutor(SynchronousExecutor())
                .setWorkerFactory(factory)
                .build()
        WorkManagerTestInitHelper.initializeTestWorkManager(context, configuration)
        workManager = WorkManager.getInstance(context)
    }

    @Test
    fun aRunThatLeavesSomethingWaitingRunsAgainWithBackoffAndOneAskedForMeanwhileGoesAtOnce() {
        val scheduler = WorkUploadScheduler(workManager, running = { false }) { T0 }
        results += SendResult.RETRY

        scheduler.sendNow()
        withNetwork()

        val waiting = awaitWork(WorkUploadScheduler.SEND) { it.runAttemptCount == 1 && it.state == WorkInfo.State.ENQUEUED }
        assertTrue(results.isEmpty())
        results += SendResult.DONE
        scheduler.sendNow()
        withNetwork()
        awaitWork(WorkUploadScheduler.SEND) { it.id != waiting.id && it.state == WorkInfo.State.SUCCEEDED }
        assertTrue(results.isEmpty())
    }

    /**
     * The sending waits for any network, the workshop's Wi-Fi without internet access too, and a
     * VPN; Android 8 can't wait for such a network, and there it waits for none.
     */
    @Test
    fun theSendingWaitsForAnyNetworkAndNeverForTheInternet() {
        val scheduler = WorkUploadScheduler(workManager, running = { false }) { T0 }
        results += SendResult.DONE

        scheduler.sendNow()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val work = awaitWork(WorkUploadScheduler.SEND) { it.state == WorkInfo.State.ENQUEUED }
            assertEquals(NetworkType.NOT_REQUIRED, work.constraints.requiredNetworkType)
            val network = checkNotNull(work.constraints.requiredNetworkRequest)
            listOf(
                NetworkCapabilities.NET_CAPABILITY_INTERNET,
                NetworkCapabilities.NET_CAPABILITY_VALIDATED,
                NetworkCapabilities.NET_CAPABILITY_NOT_VPN,
            ).forEach { assertFalse("$it", network.hasCapability(it)) }
            // Not run while no network is there.
            Thread.sleep(HELD_MILLIS)
            assertEquals(1, results.size)
            checkNotNull(WorkManagerTestInitHelper.getTestDriver(context)).setAllConstraintsMet(work.id)
        } else {
            assertEquals(Constraints.NONE, anyNetwork())
        }
        awaitWork(WorkUploadScheduler.SEND) { it.state == WorkInfo.State.SUCCEEDED }
        assertTrue(results.isEmpty())
    }

    @Test
    fun whileARunIsUnderWayAskingAgainStartsNoOther() {
        val scheduler = WorkUploadScheduler(workManager, running = { true }) { T0 }

        scheduler.sendNow()

        assertEquals(emptyList<WorkInfo>(), workManager.getWorkInfosForUniqueWork(WorkUploadScheduler.SEND).get())
    }

    @Test
    fun theDeletionWaitsForTheTimeTheNextRecordsExpireAndGoesWhenNoneAreKept() {
        val scheduler = WorkUploadScheduler(workManager, running = { false }) { T0 }

        scheduler.expireAt(T0 + DAY_MILLIS)

        val waiting = awaitWork(WorkUploadScheduler.EXPIRE) { it.state == WorkInfo.State.ENQUEUED }
        assertEquals(DAY_MILLIS, waiting.initialDelayMillis)
        assertEquals(0, deletions.get())
        checkNotNull(WorkManagerTestInitHelper.getTestDriver(context)).setInitialDelayMet(waiting.id)
        awaitWork(WorkUploadScheduler.EXPIRE) { it.state == WorkInfo.State.SUCCEEDED }
        assertEquals(1, deletions.get())

        scheduler.expireAt(T0 + DAY_MILLIS)
        scheduler.expireAt(null)
        awaitWork(WorkUploadScheduler.EXPIRE) { it.state == WorkInfo.State.CANCELLED }
    }

    /** Has the test's WorkManager take the new sending's network as there, as a phone with one would: from Android 9 on, it waits for one. */
    private fun withNetwork() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
        val work = awaitWork(WorkUploadScheduler.SEND) { it.runAttemptCount == 0 && it.state == WorkInfo.State.ENQUEUED }
        checkNotNull(WorkManagerTestInitHelper.getTestDriver(context)).setAllConstraintsMet(work.id)
    }

    /** The one work of the unique [name], once it is as [expected]: a CoroutineWorker ends off the test's thread. */
    private fun awaitWork(
        name: String,
        expected: (WorkInfo) -> Boolean,
    ): WorkInfo {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(TIMEOUT_SECONDS)
        while (true) {
            val work = workManager.getWorkInfosForUniqueWork(name).get().singleOrNull()
            if (work != null && expected(work)) return work
            check(System.nanoTime() < deadline) { "The work $name is $work" }
            Thread.sleep(POLL_MILLIS)
        }
    }

    private companion object {
        const val T0 = 1_800_000_000_000L
        val DAY_MILLIS = TimeUnit.DAYS.toMillis(1)
        const val TIMEOUT_SECONDS = 10L
        const val POLL_MILLIS = 20L
        const val HELD_MILLIS = 300L
    }
}
