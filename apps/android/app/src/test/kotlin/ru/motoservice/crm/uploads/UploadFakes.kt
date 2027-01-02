package ru.motoservice.crm.uploads

import kotlinx.coroutines.CompletableDeferred
import ru.motoservice.crm.server.ServerApi

/** WorkManager as the queue asks it: what it was asked for, and nothing run. */
class FakeScheduler : UploadScheduler {
    // Asked from other threads too, as the queue follows the account's state.
    @Volatile
    var sends = 0

    @Volatile
    var expiry: Long? = null

    override fun sendNow() {
        sends++
    }

    override fun expireAt(time: Long?) {
        expiry = time
    }
}

/** Holds the request it sends until [release] completes, then sends it to [server]: a request on its way. */
class HeldUpload(
    private val server: UploadServer,
) : UploadServer,
    ServerApi by server {
    val sent = CompletableDeferred<Unit>()
    val release = CompletableDeferred<Unit>()

    override suspend fun send(
        headers: Map<String, String>,
        request: QueuedRequest,
    ) {
        sent.complete(Unit)
        release.await()
        server.send(headers, request)
    }
}

/** The phone's network and paired server, as a test sets them. */
class FakeLink(
    var server: UploadServer? = null,
) : UploadLink {
    var online = true

    override fun online(): Boolean = online

    override fun server(): UploadServer? = server
}

/** An item of [owner] in [group], made [seq]-th, as a rule sees it: nothing sealed in it. */
fun item(
    id: String,
    group: String?,
    seq: Long,
    owner: String = ANNA,
    state: UploadState = UploadState.WAITING,
) = QueuedItem(id = id, owner = owner, group = group, kind = "work_order.comment", seq = seq, state = state, sealed = "")

fun queueOf(vararg items: QueuedItem) = QueueFile(nextSeq = items.size + 1L, items = items.toList())

const val ANNA = "u1"
const val BORIS = "u2"
