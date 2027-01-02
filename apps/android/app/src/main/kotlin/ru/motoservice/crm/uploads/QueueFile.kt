package ru.motoservice.crm.uploads

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/** Where an item of the upload queue stands (docs/modules/work-orders.md, App). */
@Serializable
enum class UploadState {
    /** It goes once the items made before it in its group have gone, and the server answers. */
    WAITING,

    /** Its tries failed [MAX_TRIES] times: it waits for the user, and the items of its group wait behind it. */
    STUCK,

    /** The server refused it, for [QueuedItem.refusal]: nothing sends it again, and the items behind it go on. */
    REFUSED,
}

/**
 * An item of the upload queue as the phone keeps it. Whose it is and where it stands are in the
 * clear; what it sends, its Idempotency-Key and its label are in [sealed], which only the phone's
 * Keystore key opens, and only for this item with its owner, group and kind ([UploadStore.open]).
 */
@Serializable
data class QueuedItem(
    val id: String,
    /** The id of the user who made it: it goes only under their session, since the server takes the author from it. */
    val owner: String,
    /** The items of one group, such as one work order's, go in the order made; an item of no group waits for none. */
    val group: String? = null,
    /** What it makes, such as `work_order.comment`, for the words that describe it. */
    val kind: String,
    /** Its place in the order the phone's items were made. */
    val seq: Long,
    val state: UploadState = UploadState.WAITING,
    /** The tries that failed in a way worth another, since it was made or last retried. */
    val attempts: Int = 0,
    /** The earliest time of its next try, in epoch milliseconds, when the server said when (Retry-After). */
    val notBefore: Long = 0,
    /** Why it is [UploadState.REFUSED]: the API error code the server refused it with, or [UNREADABLE]. */
    val refusal: String? = null,
    internal val sealed: String,
)

/** What the queue keeps about a user whose items it holds, or held. */
@Serializable
data class QueueOwner(
    val user: String,
    /** When the phone was first seen without the user signed in and their items waiting: they go [KEEP_MILLIS] later. */
    val signedOutAt: Long? = null,
    /** Their items were deleted for their age, which their next sign-in says. */
    val expired: Boolean = false,
)

/** The whole upload queue, as [UploadStore] keeps it in one file. */
@Serializable
data class QueueFile(
    val format: Int = FORMAT,
    val nextSeq: Long = 1,
    val items: List<QueuedItem> = emptyList(),
    val owners: List<QueueOwner> = emptyList(),
) {
    companion object {
        /** The file's format: an older one is upgraded as it is read, and a newer one refused ([QueueDisk]). */
        const val FORMAT = 1
    }
}

/**
 * What an item sends, sealed in it: the request, the Idempotency-Key made with it, which every try
 * sends again so that the server posts it once (spec §15, case 5), and the words for the list of
 * unsent records.
 */
@Serializable
data class QueuedRequest(
    val method: String,
    /** The path's segments, such as `api`, `v1`, `vehicles`, the vehicle's id and `readings`. */
    val path: List<String>,
    val body: JsonElement? = null,
    val idempotencyKey: String,
    val label: String,
)

/** A request to queue, as a screen makes it. */
class UploadRequest(
    /** What it makes, such as `work_order.comment`. */
    val kind: String,
    /** Its group, such as `work_order:<id>`: the items of a group go in the order made. Null for none. */
    val group: String?,
    /** What the list of unsent records calls it, such as a comment on order 125, in words from strings.xml. */
    val label: String,
    val method: String,
    val path: List<String>,
    val body: JsonElement?,
) {
    init {
        require(method in METHODS) { "A queued request posts, puts, patches or deletes" }
        require(path.isNotEmpty() && path.none { it.isEmpty() }) { "A queued request names its path" }
        require(group == null || group.isNotBlank()) { "A group has a name" }
        require(kind.isNotBlank()) { "A queued request names its kind" }
    }

    private companion object {
        val METHODS = setOf("POST", "PUT", "PATCH", "DELETE")
    }
}
