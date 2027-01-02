package ru.motoservice.crm.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import ru.motoservice.crm.R
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.uploads.QueuedItem
import ru.motoservice.crm.uploads.UploadQueue
import ru.motoservice.crm.uploads.UploadState
import java.io.IOException

/** One of the unsent records of the user signed in, as the list shows it. */
data class UploadRow(
    val id: String,
    val kind: String,
    /** What the record is, once the phone has opened it. */
    val label: String?,
    val state: UploadState,
    val refusal: String?,
)

/** The unsent records, as the screens show and count them. */
data class UploadsState(
    /** The records of the user signed in, oldest first: no one else's ever show. */
    val mine: List<UploadRow> = emptyList(),
    /** Every user's records on the phone, which disconnecting it deletes. */
    val onPhone: Int = 0,
    /** Whether some of them are someone else's than the user signed in. */
    val others: Boolean = false,
    /** What the last retry or deletion ended with, when it failed. */
    val notice: Notice? = null,
)

/**
 * The upload queue as the screens see it: the list of the user's unsent records with what each
 * waits for, to retry or delete, a part of the view model with a state of its own. The user is the
 * one whose session the phone keeps, so that their records show after a restart, before the server
 * names them, off the workshop's network too.
 */
class UploadControls(
    private val scope: CoroutineScope,
    private val queue: UploadQueue,
    account: Account,
) {
    private val labels = MutableStateFlow<Map<String, String>>(emptyMap())
    private val notice = MutableStateFlow<Notice?>(null)
    private val user = account.state.map { (it as? AccountState.SignedIn)?.userId }.distinctUntilChanged()

    val state: StateFlow<UploadsState> =
        combine(queue.items, user, labels, notice, ::uploadsState).stateIn(scope, SharingStarted.Eagerly, UploadsState())

    init {
        // A label is sealed with its record: each opens off the main thread, once, and only the user's own.
        scope.launch {
            state.map { state -> state.mine.map { it.id } }.distinctUntilChanged().collect { ids ->
                (ids - labels.value.keys).forEach { id -> queue.label(id)?.let { label -> labels.update { it + (id to label) } } }
            }
        }
        scope.launch { user.collect { labels.value = emptyMap() } }
    }

    /** Tries the stuck record [id] again. */
    fun retry(id: String) = change { queue.retry(id) }

    /** Deletes the stuck or refused record [id]. */
    fun delete(id: String) = change { queue.delete(id) }

    private fun change(action: suspend () -> Boolean) {
        notice.value = null
        scope.launch {
            try {
                action()
            } catch (ignored: IOException) {
                notice.value = Notice.Text(R.string.uploads_not_changed)
            }
        }
    }
}

/** The unsent records [items] as [user] sees them, with the [labels] opened so far. */
fun uploadsState(
    items: List<QueuedItem>,
    user: String?,
    labels: Map<String, String>,
    notice: Notice?,
): UploadsState {
    val mine = if (user == null) emptyList() else items.filter { it.owner == user }.sortedBy { it.seq }
    return UploadsState(
        mine = mine.map { UploadRow(it.id, it.kind, labels[it.id], it.state, it.refusal) },
        onPhone = items.size,
        others = items.any { it.owner != user },
        notice = notice,
    )
}
