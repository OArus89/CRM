package ru.motoservice.crm.uploads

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
