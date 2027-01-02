package ru.motoservice.crm

import android.app.Application
import android.content.Context
import androidx.work.WorkManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import ru.motoservice.crm.account.ACCOUNT_KEY_ALIAS
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.DeviceSecrets
import ru.motoservice.crm.account.KeystoreCipher
import ru.motoservice.crm.account.PreferenceNotices
import ru.motoservice.crm.account.PreferenceSlots
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.pairing.PairedServerStore
import ru.motoservice.crm.ui.wipeCache
import ru.motoservice.crm.update.AppUpdates
import ru.motoservice.crm.uploads.PairedUploadLink
import ru.motoservice.crm.uploads.SendResult
import ru.motoservice.crm.uploads.UPLOAD_KEY_ALIAS
import ru.motoservice.crm.uploads.UploadQueue
import ru.motoservice.crm.uploads.UploadSender
import ru.motoservice.crm.uploads.UploadSessions
import ru.motoservice.crm.uploads.UploadStore
import ru.motoservice.crm.uploads.WorkUploadScheduler
import java.io.File

/** The app, which keeps [AppGraph] for as long as its process lives. */
class MotoServiceApplication : Application() {
    val graph: AppGraph by lazy { AppGraph(this) }

    override fun onCreate() {
        super.onCreate()
        graph.start()
    }
}

/** The app's [AppGraph], from any of its contexts. */
fun appGraph(context: Context): AppGraph = (context.applicationContext as MotoServiceApplication).graph

/**
 * What the app keeps for as long as its process lives: the phone's account, which the screens and
 * the upload queue's workers share, so that a session that ends for one ends for all, and the
 * upload queue (architecture §13), which outlives a session.
 */
class AppGraph(
    context: Context,
) {
    private val app = context.applicationContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val loading = Mutex()

    @Volatile
    private var loaded = false

    private val link = PairedUploadLink(app, PairedServerStore(app))

    // A Keystore key of its own, apart from the account's, which the account deletes as it forgets its secrets.
    private val store = UploadStore(File(app.noBackupFilesDir, UPLOADS_DIRECTORY), KeystoreCipher(UPLOAD_KEY_ALIAS))

    val account: Account =
        Account(
            servers = PairedServerStore(app),
            secrets = DeviceSecrets(PreferenceSlots(app), KeystoreCipher(ACCOUNT_KEY_ALIAS)),
            wipeCache = { wipeCache(app.cacheDir, keep = setOf(AppUpdates.DOWNLOAD_DIRECTORY)) },
            dropUploads = store::dropAll,
            notices = PreferenceNotices(app),
        )

    private val scheduler: WorkUploadScheduler =
        WorkUploadScheduler(WorkManager.getInstance(app), running = { sender.rerunIfRunning() })

    /** What sessions do to the upload queue. */
    val sessions: UploadSessions = UploadSessions(store, account, scheduler)

    /** The upload queue, as the screens use it. */
    val uploads: UploadQueue = UploadQueue(store, account, scheduler)

    private val sender: UploadSender = UploadSender(store, account, sessions, link)

    /** Settles the queue at each change of the account, and sends it once someone is signed in, and once a network is back. */
    fun start() {
        scope.launch { account.state.collect { if (loaded) sessions.settle() } }
        scope.launch { uploads.sendOnSignIn() }
        link.watch { scope.launch { uploads.wake() } }
    }

    /**
     * Reads the account afresh, as each new screen state does, and returns the paired server, if the
     * phone is paired. The queue then settles, for the user signed in.
     */
    suspend fun loadAccount(): PairedServer? =
        loading.withLock {
            account.load().also {
                loaded = true
                sessions.settle()
            }
        }

    /** Sends the upload queue, as [ru.motoservice.crm.uploads.UploadWorker] does. */
    suspend fun sendUploads(): SendResult {
        ensureLoaded()
        return sender.run()
    }

    /** Deletes what waited too long, as [ru.motoservice.crm.uploads.UploadExpiryWorker] does. */
    suspend fun expireUploads() {
        ensureLoaded()
        sessions.settle()
    }

    /** Reads the account once in this process, before a worker uses it, unless a screen has. */
    private suspend fun ensureLoaded() {
        loading.withLock {
            if (!loaded) {
                account.load()
                loaded = true
                sessions.settle()
            }
        }
    }

    private companion object {
        /** In the app's storage that backups leave out (backup_rules.xml, data_extraction_rules.xml). */
        const val UPLOADS_DIRECTORY = "uploads"
    }
}
