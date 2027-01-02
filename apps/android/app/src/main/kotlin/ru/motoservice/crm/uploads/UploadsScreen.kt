package ru.motoservice.crm.uploads

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ru.motoservice.crm.R
import ru.motoservice.crm.api.ApiException
import ru.motoservice.crm.ui.Notice
import ru.motoservice.crm.ui.Page
import ru.motoservice.crm.ui.UploadControls
import ru.motoservice.crm.ui.UploadRow
import ru.motoservice.crm.ui.UploadsState
import ru.motoservice.crm.ui.WideButton
import ru.motoservice.crm.ui.noticeText
import ru.motoservice.crm.ui.russianNumber

/** The unsent records of the user signed in, as [controls] show them. */
@Composable
fun UploadsScreen(
    controls: UploadControls,
    onBack: () -> Unit,
    modifier: Modifier,
) {
    val uploads by controls.state.collectAsStateWithLifecycle()
    UploadsScreen(uploads, controls::retry, controls::delete, onBack, modifier)
}

/** Opens the unsent records of the user signed in, while some wait. */
@Composable
fun UploadsButton(
    count: Int,
    onClick: () -> Unit,
) {
    if (count > 0) WideButton(stringResource(R.string.uploads_open, russianNumber(count.toLong())), onClick, primary = false)
}

/**
 * The unsent records of the user signed in (docs/modules/work-orders.md, App), oldest first: what
 * each is, and what it waits for. A stuck one can be tried again or deleted; a refused one shows the
 * server's reason, and can be deleted. One that waits goes by itself.
 */
@Composable
fun UploadsScreen(
    uploads: UploadsState,
    onRetry: (String) -> Unit,
    onDelete: (String) -> Unit,
    onBack: () -> Unit,
    modifier: Modifier,
) {
    Page(modifier) {
        Text(stringResource(R.string.uploads_title), style = MaterialTheme.typography.headlineSmall)
        uploads.notice?.let { Text(noticeText(it), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.error) }
        if (uploads.mine.isEmpty()) Text(stringResource(R.string.uploads_none), style = MaterialTheme.typography.bodyLarge)
        uploads.mine.forEachIndexed { index, row ->
            if (index > 0) HorizontalDivider()
            UploadItem(row, onRetry, onDelete)
        }
        Spacer(Modifier.weight(1f))
        WideButton(R.string.back, onBack, primary = false)
    }
}

@Composable
private fun UploadItem(
    row: UploadRow,
    onRetry: (String) -> Unit,
    onDelete: (String) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(row.label ?: stringResource(R.string.uploads_record), style = MaterialTheme.typography.titleMedium)
        val waiting = row.state == UploadState.WAITING
        Text(
            stringResource(stateText(row.state)),
            style = MaterialTheme.typography.bodyLarge,
            color = if (waiting) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.error,
        )
        row.refusal?.let { Text(noticeText(refusalNotice(it)), style = MaterialTheme.typography.bodyLarge) }
        if (row.state == UploadState.STUCK) WideButton(R.string.uploads_retry, { onRetry(row.id) })
        if (!waiting) WideButton(R.string.uploads_delete, { onDelete(row.id) }, primary = false)
    }
}

/** What a record's [state] reads as. */
fun stateText(state: UploadState): Int =
    when (state) {
        UploadState.WAITING -> R.string.uploads_waiting
        UploadState.STUCK -> R.string.uploads_stuck
        UploadState.REFUSED -> R.string.uploads_refused
    }

/**
 * Why a record was refused, from the [code] the server refused it with, or [UNREADABLE]. The
 * screens that queue records add what their own codes mean (#169).
 */
fun refusalNotice(code: String): Notice =
    when (code) {
        UNREADABLE -> Notice.Text(R.string.uploads_unreadable)
        ApiException.FORBIDDEN -> Notice.Text(R.string.uploads_refused_forbidden)
        else -> Notice.Text(R.string.uploads_refused_code, code)
    }
