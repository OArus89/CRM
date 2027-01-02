package ru.motoservice.crm.uploads

import java.util.concurrent.TimeUnit

/*
 * Whose items wait, and for how long (architecture §13; docs/modules/work-orders.md, App): pure
 * functions of the queue, which the JVM tests check rule by rule.
 */

/** How long a signed-out user's items wait for their next sign-in on the phone. */
val KEEP_MILLIS: Long = TimeUnit.DAYS.toMillis(7)

/** Who is signed in on the phone, as the queue sees it. */
sealed interface SignedInAs {
    /** No one: every owner's items wait for them. */
    data object Nobody : SignedInAs

    data class User(
        val id: String,
    ) : SignedInAs

    /** Someone, whom the server hasn't named yet, as after a restart: the queue changes nothing for them. */
    data object Unknown : SignedInAs
}

/**
 * The queue at [now], with [signedIn] signed in. First the items of every owner signed out for
 * [KEEP_MILLIS] or more go, and their next sign-in will say so. Then each other owner whose items
 * wait gets the time the phone was first seen without them signed in, from which their items count
 * their days; the user signed in has none, since their items go now.
 */
fun QueueFile.settled(
    signedIn: SignedInAs,
    now: Long,
): QueueFile {
    val purged = purged(now)
    if (signedIn == SignedInAs.Unknown) return purged
    val current = (signedIn as? SignedInAs.User)?.id
    val waiting = purged.items.map { it.owner }.toSet()
    val known = purged.owners.associateBy { it.user }
    val owners =
        (known.keys + waiting).map { user ->
            val owner = known[user] ?: QueueOwner(user)
            when {
                user == current -> owner.copy(signedOutAt = null)
                user in waiting && owner.signedOutAt == null -> owner.copy(signedOutAt = now)
                else -> owner
            }
        }
    return purged.copy(owners = owners).normalized()
}

/** The queue without the items of owners signed out for [KEEP_MILLIS] or more, whose next sign-in will say so. */
fun QueueFile.purged(now: Long): QueueFile {
    val expired = owners.filter { owner -> owner.signedOutAt?.let { now - it >= KEEP_MILLIS } == true }.map { it.user }.toSet()
    if (expired.isEmpty()) return this
    val deleted = items.filter { it.owner in expired }.map { it.owner }.toSet()
    return copy(
        items = items.filter { it.owner !in expired },
        owners =
            owners.map { owner ->
                if (owner.user in expired) {
                    owner.copy(signedOutAt = null, expired = owner.expired || owner.user in deleted)
                } else {
                    owner
                }
            },
    ).normalized()
}

/** When the next owner's items go for their age, if any wait for a signed-out owner. */
fun QueueFile.nextExpiry(): Long? = owners.mapNotNull { it.signedOutAt }.minOrNull()?.let { it + KEEP_MILLIS }

/** What the queue keeps about [user], if anything. */
fun QueueFile.owner(user: String): QueueOwner? = owners.firstOrNull { it.user == user }

/** The queue with what it keeps about [user] changed by [change]. */
fun QueueFile.withOwner(
    user: String,
    change: (QueueOwner) -> QueueOwner,
): QueueFile {
    val changed = change(owner(user) ?: QueueOwner(user))
    return copy(owners = owners.filter { it.user != user } + changed).normalized()
}

/** The queue without the items of [user], and without what it kept about them, unless they have to be told something. */
fun QueueFile.withoutItemsOf(user: String): QueueFile = without { it.owner == user }

/** The queue without the item [id]. */
fun QueueFile.withoutItem(id: String): QueueFile = without { it.id == id }

/**
 * The queue without the items [deleted] matches, and without what it kept about users left with
 * none, unless they have to be told something.
 */
fun QueueFile.without(deleted: (QueuedItem) -> Boolean): QueueFile = copy(items = items.filterNot(deleted)).normalized()

/** The queue without what it keeps about users who have no items and nothing to be told. */
private fun QueueFile.normalized(): QueueFile {
    val waiting = items.map { it.owner }.toSet()
    return copy(owners = owners.filter { it.user in waiting || it.expired })
}
