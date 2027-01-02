package ru.motoservice.crm.uploads

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.TimeUnit

/** The upload queue's order, tries and days, rule by rule (docs/modules/work-orders.md, App). */
class QueueRulesTest {
    @Test
    fun `the records of one order go in the order made, and orders and readings don't wait for each other`() {
        val queue =
            queueOf(
                item("a1", ORDER_1, 1),
                item("b1", ORDER_2, 2),
                item("a2", ORDER_1, 3),
                item("r1", null, 4),
                item("r2", null, 5),
            )

        assertEquals(listOf("a1", "b1", "r1", "r2"), queue.dueHeads(ANNA, NOW).ids())
        // Once the first record of order 1 went, its next one goes, in its place among the others.
        assertEquals(listOf("b1", "a2", "r1", "r2"), queue.withoutItem("a1").dueHeads(ANNA, NOW).ids())
    }

    @Test
    fun `a stuck record holds its order, and only its order`() {
        val queue = queueOf(item("a1", ORDER_1, 1, state = UploadState.STUCK), item("a2", ORDER_1, 2), item("b1", ORDER_2, 3))

        assertEquals(listOf("b1"), queue.dueHeads(ANNA, NOW).ids())
        assertTrue(queue.pending(ANNA))
        assertFalse(queue.withoutItem("b1").pending(ANNA))
    }

    @Test
    fun `a refused record holds nothing, and the records behind it go on`() {
        val queue = queueOf(item("a1", ORDER_1, 1).refused("FORBIDDEN"), item("a2", ORDER_1, 2))

        assertEquals(listOf("a2"), queue.dueHeads(ANNA, NOW).ids())
    }

    @Test
    fun `another user's records never go for the user signed in, nor hold theirs`() {
        val queue = queueOf(item("b1", ORDER_1, 1, owner = BORIS), item("a1", ORDER_1, 2))

        assertEquals(listOf("a1"), queue.dueHeads(ANNA, NOW).ids())
        assertEquals(listOf("b1"), queue.dueHeads(BORIS, NOW).ids())
    }

    @Test
    fun `a record waits out its Retry-After when the server asks for longer than its backoff`() {
        val waiting = item("a1", ORDER_1, 1).failed(NOW, retryAfterMillis = 120_000)
        val queue = queueOf(waiting, item("b1", ORDER_2, 2))

        assertEquals(NOW + 120_000, waiting.notBefore)
        assertEquals(listOf("b1"), queue.dueHeads(ANNA, NOW + 119_999).ids())
        assertEquals(listOf("a1", "b1"), queue.dueHeads(ANNA, NOW + 120_000).ids())
        // Not due yet, it still goes later.
        assertTrue(queueOf(waiting).pending(ANNA))
        // A shorter Retry-After waits the backoff.
        assertEquals(NOW + FIRST_BACKOFF_MILLIS, item("a1", ORDER_1, 1).failed(NOW, retryAfterMillis = 1_000).notBefore)
    }

    @Test
    fun `after each failed try a record waits twice as long as after the one before, up to five hours`() {
        var record = item("a1", ORDER_1, 1)
        val waits =
            List(MAX_TRIES - 1) {
                record = record.failed(NOW)
                record.notBefore - NOW
            }

        assertEquals(List(MAX_TRIES - 1) { FIRST_BACKOFF_MILLIS shl it }, waits)
        assertEquals(TimeUnit.SECONDS.toMillis(30), backoffMillis(1))
        assertEquals(MAX_BACKOFF_MILLIS, backoffMillis(20))
        assertEquals(MAX_BACKOFF_MILLIS, backoffMillis(Int.MAX_VALUE))
    }

    @Test
    fun `ten failed tries make a record stuck, and trying it again gives it all its tries back`() {
        var record = item("a1", ORDER_1, 1)
        repeat(MAX_TRIES - 1) { record = record.failed(NOW) }
        assertEquals(UploadState.WAITING, record.state)
        assertEquals(MAX_TRIES - 1, record.attempts)

        record = record.failed(NOW, retryAfterMillis = 60_000)

        assertEquals(UploadState.STUCK, record.state)
        assertEquals(0, record.notBefore)
        val retried = record.retried()
        assertEquals(UploadState.WAITING, retried.state)
        assertEquals(0, retried.attempts)
        assertEquals(record.sealed, retried.sealed)
    }

    @Test
    fun `a signed-out user's records count their days from when the phone first saw them signed out`() {
        val queue = queueOf(item("a1", ORDER_1, 1), item("b1", ORDER_2, 2, owner = BORIS))

        val signedOut = queue.settled(SignedInAs.Nobody, NOW)
        val later = signedOut.settled(SignedInAs.Nobody, NOW + DAY)
        val annaBack = later.settled(SignedInAs.User(ANNA), NOW + 2 * DAY)

        assertEquals(NOW, later.owner(ANNA)?.signedOutAt)
        assertEquals(NOW, later.owner(BORIS)?.signedOutAt)
        assertNull(annaBack.owner(ANNA)?.signedOutAt)
        assertEquals(NOW, annaBack.owner(BORIS)?.signedOutAt)
        assertEquals(NOW + KEEP_MILLIS, annaBack.nextExpiry())
        // Signed out again, Anna's days start anew.
        assertEquals(NOW + 3 * DAY, annaBack.settled(SignedInAs.Nobody, NOW + 3 * DAY).owner(ANNA)?.signedOutAt)
    }

    @Test
    fun `seven days after the sign-out the records go, and the user's next sign-in is told, once`() {
        val signedOut = queueOf(item("a1", ORDER_1, 1), item("b1", ORDER_2, 2, owner = BORIS)).settled(SignedInAs.User(BORIS), NOW)

        val sixDays = signedOut.settled(SignedInAs.User(BORIS), NOW + 6 * DAY)
        val eightDays = signedOut.settled(SignedInAs.User(BORIS), NOW + 8 * DAY)

        assertEquals(listOf("a1", "b1"), sixDays.items.ids())
        assertEquals(listOf("b1"), eightDays.items.ids())
        assertEquals(true, eightDays.owner(ANNA)?.expired)
        assertNull(eightDays.nextExpiry())
        val told = eightDays.withOwner(ANNA) { it.copy(expired = false) }
        assertNull(told.owner(ANNA))
    }

    @Test
    fun `a user the server hasn't named yet changes no one's days`() {
        val signedOut = queueOf(item("a1", ORDER_1, 1)).settled(SignedInAs.Nobody, NOW)

        assertEquals(signedOut, signedOut.settled(SignedInAs.Unknown, NOW + DAY))
        assertEquals(emptyList<String>(), signedOut.settled(SignedInAs.Unknown, NOW + KEEP_MILLIS).items.ids())
    }

    @Test
    fun `what the queue keeps about a user goes with their last record, unless they are to be told`() {
        val queue = queueOf(item("a1", ORDER_1, 1), item("a2", ORDER_2, 2)).settled(SignedInAs.Nobody, NOW)

        assertEquals(NOW, queue.withoutItem("a1").owner(ANNA)?.signedOutAt)
        assertNull(queue.withoutItem("a1").withoutItem("a2").owner(ANNA))
        assertNull(queue.withoutItemsOf(ANNA).owner(ANNA))
        assertEquals(emptyList<String>(), queue.withoutItemsOf(ANNA).items.ids())
    }

    private fun List<QueuedItem>.ids() = map { it.id }

    private companion object {
        const val ORDER_1 = "work_order:1"
        const val ORDER_2 = "work_order:2"
        const val NOW = 1_800_000_000_000L
        val DAY = TimeUnit.DAYS.toMillis(1)
    }
}
