package ru.motoservice.crm.uploads

import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.Configuration
import androidx.work.ListenableWorker
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import org.junit.Assert.assertEquals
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

        val waiting = awaitWork(WorkUploadScheduler.SEND) { it.runAttemptCount == 1 && it.state == WorkInfo.State.ENQUEUED }
        assertTrue(results.isEmpty())
        results += SendResult.DONE
        scheduler.sendNow()
        awaitWork(WorkUploadScheduler.SEND) { it.id != waiting.id && it.state == WorkInfo.State.SUCCEEDED }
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
    }
}
