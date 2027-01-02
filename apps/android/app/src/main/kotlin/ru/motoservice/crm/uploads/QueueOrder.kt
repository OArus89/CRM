package ru.motoservice.crm.uploads

/*
 * The order the upload queue sends in, and its tries (docs/modules/work-orders.md, App): pure
 * functions of the queue, which the JVM tests check rule by rule.
 */

/** The failed tries after which an item is stuck. */
const val MAX_TRIES = 10

/** Why an item the phone can no longer open is refused: no server said so, the phone did. */
const val UNREADABLE = "UNREADABLE"

/**
 * The items of [owner] that go now, oldest first: the head of each group, its first item the server
 * hasn't refused, while it waits, its Retry-After is over, and this run hasn't [tried] it. A stuck
 * head holds its group, so that one order's changes keep their order; a refused item holds nothing.
 * Other owners' items never go for [owner], and the groups of one owner don't wait for each other.
 */
fun QueueFile.dueHeads(
    owner: String,
    now: Long,
    tried: Set<String> = emptySet(),
): List<QueuedItem> = heads(owner).filter { it.state == UploadState.WAITING && it.notBefore <= now && it.id !in tried }

/** Whether an item of [owner] will go without anyone pressing anything: a waiting head of its group. */
fun QueueFile.pending(owner: String): Boolean = heads(owner).any { it.state == UploadState.WAITING }

/** The head of each of [owner]'s groups, oldest first; an item of no group is a group of its own. */
private fun QueueFile.heads(owner: String): List<QueuedItem> =
    items
        .filter { it.owner == owner }
        .sortedBy { it.seq }
        .groupBy { it.group?.let { group -> "group:$group" } ?: "item:${it.id}" }
        .values
        .mapNotNull { group -> group.firstOrNull { it.state != UploadState.REFUSED } }
        .sortedBy { it.seq }

/**
 * This item after a try that failed in a way worth another, such as a lost connection, a 5xx, 408 or
 * 429: stuck once [MAX_TRIES] have failed; otherwise it waits at least [retryAfterMillis], when the
 * server said how long.
 */
fun QueuedItem.failed(
    now: Long,
    retryAfterMillis: Long? = null,
): QueuedItem {
    val attempts = attempts + 1
    return if (attempts >= MAX_TRIES) {
        copy(attempts = attempts, state = UploadState.STUCK, notBefore = 0)
    } else {
        copy(attempts = attempts, notBefore = retryAfterMillis?.let { now + it } ?: 0)
    }
}

/**
 * This stuck item tried again from the start, as the user asks: it keeps the key made with it, so a
 * try whose answer was lost is never posted twice, and it has all its tries again.
 */
fun QueuedItem.retried(): QueuedItem = copy(state = UploadState.WAITING, attempts = 0, notBefore = 0, refusal = null)

/** This item refused for [reason]: nothing sends it again. */
fun QueuedItem.refused(reason: String): QueuedItem = copy(state = UploadState.REFUSED, refusal = reason, notBefore = 0)
