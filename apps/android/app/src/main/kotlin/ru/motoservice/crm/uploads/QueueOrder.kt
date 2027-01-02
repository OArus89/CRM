package ru.motoservice.crm.uploads

import java.util.concurrent.TimeUnit

/*
 * The order the upload queue sends in, and its tries (docs/modules/work-orders.md, App): pure
 * functions of the queue, which the JVM tests check rule by rule.
 */

/** The failed tries after which an item is stuck. */
const val MAX_TRIES = 10

/** How long an item waits after its first failed try: each next one waits twice as long, as WorkManager's backoff does. */
val FIRST_BACKOFF_MILLIS: Long = TimeUnit.SECONDS.toMillis(30)

/** The longest an item waits between tries, as WorkManager's longest backoff. */
val MAX_BACKOFF_MILLIS: Long = TimeUnit.HOURS.toMillis(5)

/** Why an item the phone can no longer open is refused: no server said so, the phone did. */
const val UNREADABLE = "UNREADABLE"

/**
 * The items of [owner] that go at [now], oldest first: the head of each group, its first item the
 * server hasn't refused, while it waits and its wait after a failed try is over. A stuck head holds
 * its group, so that one order's changes keep their order; a refused item holds nothing. Other
 * owners' items never go for [owner], and the groups of one owner don't wait for each other.
 */
fun QueueFile.dueHeads(
    owner: String,
    now: Long,
): List<QueuedItem> = heads(owner).filter { it.state == UploadState.WAITING && it.notBefore <= now }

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
 * This item after a try that failed in a way worth another: a 5xx, 408 or 429, or the phone failing to
 * open it. Stuck once [MAX_TRIES] have failed; otherwise it waits out its backoff, from
 * [FIRST_BACKOFF_MILLIS] after the first, or [retryAfterMillis] when the server said longer, so that
 * no run started at once, as when something is queued, counts a second try sooner.
 */
fun QueuedItem.failed(
    now: Long,
    retryAfterMillis: Long? = null,
): QueuedItem {
    val attempts = attempts + 1
    return if (attempts >= MAX_TRIES) {
        copy(attempts = attempts, state = UploadState.STUCK, notBefore = 0)
    } else {
        copy(attempts = attempts, notBefore = now + maxOf(backoffMillis(attempts), retryAfterMillis ?: 0))
    }
}

/** How long an item waits after its [failures]-th failed try in a row. */
fun backoffMillis(failures: Int): Long =
    (FIRST_BACKOFF_MILLIS shl (failures - 1).coerceIn(0, MAX_DOUBLINGS)).coerceAtMost(MAX_BACKOFF_MILLIS)

/** More doublings than any backoff takes to reach [MAX_BACKOFF_MILLIS]. */
private const val MAX_DOUBLINGS = 20

/**
 * This stuck item tried again from the start, as the user asks: it keeps the key made with it, so a
 * try whose answer was lost is never posted twice, and it has all its tries again.
 */
fun QueuedItem.retried(): QueuedItem = copy(state = UploadState.WAITING, attempts = 0, notBefore = 0, refusal = null)

/** This item refused for [reason]: nothing sends it again. */
fun QueuedItem.refused(reason: String): QueuedItem = copy(state = UploadState.REFUSED, refusal = reason, notBefore = 0)
