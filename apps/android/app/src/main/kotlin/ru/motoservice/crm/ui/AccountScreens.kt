package ru.motoservice.crm.ui

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import ru.motoservice.crm.R
import ru.motoservice.crm.account.AccountState

/** [notice], as the person reads it. */
@Composable
fun noticeText(notice: Notice): String =
    when (notice) {
        is Notice.Text -> if (notice.argument == null) stringResource(notice.id) else stringResource(notice.id, notice.argument)
        is Notice.Wait -> pluralStringResource(notice.id, notice.minutes.toInt(), notice.minutes)
    }

/** Names the phone before it pairs: the owner sees the name in the list of devices. */
@Composable
fun DeviceNameScreen(
    screen: Screen.DeviceName,
    onName: (String) -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier,
) {
    var name by rememberSaveable(screen.code) { mutableStateOf(screen.suggested) }
    val named = name.isNotBlank()
    Page(modifier) {
        Text(stringResource(R.string.device_name_title), style = MaterialTheme.typography.headlineSmall)
        Text(stringResource(R.string.device_name_hint, screen.server.hosts.first()), style = MaterialTheme.typography.bodyLarge)
        OutlinedTextField(
            value = name,
            onValueChange = { name = it.take(DEVICE_NAME_MAX_LENGTH) },
            label = { Text(stringResource(R.string.device_name_label)) },
            singleLine = true,
            enabled = !screen.working,
            isError = !named,
            supportingText = { if (!named) Text(stringResource(R.string.device_name_empty)) },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { if (named) onName(name) }),
            modifier = Modifier.fillMaxWidth(),
        )
        Progress(screen.working, screen.notice)
        WideButton(R.string.device_name_button, { onName(name) }, enabled = named && !screen.working)
        WideButton(R.string.cancel, onCancel, primary = false)
    }
}

/**
 * Signing in on a paired phone (AUTH-001). What was typed stays when the server refuses or can't
 * be reached; the password is never saved with the screen's state.
 */
@Composable
fun SignInForm(
    session: SessionState,
    onSignIn: (login: String, password: String) -> Unit,
) {
    var login by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    Text(stringResource(R.string.sign_in_title), style = MaterialTheme.typography.titleLarge)
    OutlinedTextField(
        value = login,
        onValueChange = { login = it },
        label = { Text(stringResource(R.string.sign_in_login)) },
        singleLine = true,
        enabled = !session.working,
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Next),
        modifier = Modifier.fillMaxWidth(),
    )
    OutlinedTextField(
        value = password,
        onValueChange = { password = it },
        label = { Text(stringResource(R.string.sign_in_password)) },
        singleLine = true,
        enabled = !session.working,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { onSignIn(login, password) }),
        modifier = Modifier.fillMaxWidth(),
    )
    Progress(session.working, session.notice)
    WideButton(R.string.sign_in_button, { onSignIn(login, password) }, enabled = !session.working)
}

/** Who is signed in, and what they can do from Home. */
@Composable
fun SignedInPanel(
    account: AccountState.SignedIn,
    session: SessionState,
    canScan: Boolean,
    onScan: () -> Unit,
    onSignOut: () -> Unit,
) {
    val user = account.user
    Text(
        if (user == null) stringResource(R.string.signed_in) else stringResource(R.string.signed_in_as, user.displayName),
        style = MaterialTheme.typography.titleMedium,
    )
    if (canScan) WideButton(R.string.home_scan_button, onScan, enabled = !session.working)
    Progress(session.working, session.notice)
    WideButton(R.string.sign_out_button, onSignOut, primary = false, enabled = !session.working)
}

/**
 * What Home shows of a paired phone whose Keystore failed to open its secrets (#69): what happened,
 * and retrying, which shows that it works and what it ended with, as signing in does.
 */
@Composable
fun SecretsUnavailablePanel(
    session: SessionState,
    onRetry: () -> Unit,
) {
    Text(stringResource(R.string.account_secrets_unavailable), style = MaterialTheme.typography.titleMedium)
    Progress(session.working, session.notice)
    WideButton(R.string.retry, onRetry, enabled = !session.working)
}

/**
 * What signing out asks while the user's unsent records wait on the phone: keep them until their
 * next sign-in, or delete them, which it asks once more (docs/modules/work-orders.md, App).
 */
@Composable
fun SignOutDialog(
    confirm: SignOutConfirm?,
    onKeep: () -> Unit,
    onDelete: () -> Unit,
    onConfirmDelete: () -> Unit,
    onCancel: () -> Unit,
) {
    val count = confirm?.count?.toLong() ?: 0
    when (confirm) {
        null -> Unit
        is SignOutConfirm.Keep ->
            AlertDialog(
                onDismissRequest = onCancel,
                text = { Text(stringResource(R.string.sign_out_uploads, russianNumber(count))) },
                confirmButton = { TextButton(onClick = onKeep) { Text(stringResource(R.string.sign_out_keep)) } },
                dismissButton = {
                    Row {
                        TextButton(onClick = onDelete) { Text(stringResource(R.string.sign_out_delete)) }
                        TextButton(onClick = onCancel) { Text(stringResource(R.string.cancel)) }
                    }
                },
            )
        is SignOutConfirm.Delete ->
            AlertDialog(
                onDismissRequest = onCancel,
                text = {
                    // The singular pronoun for exactly one record: 21 take the singular noun, and a plural pronoun.
                    val text =
                        if (count == 1L) {
                            stringResource(R.string.sign_out_delete_confirm_one)
                        } else {
                            russianPluralString(R.plurals.sign_out_delete_confirm, count, russianNumber(count))
                        }
                    Text(text)
                },
                confirmButton = { TextButton(onClick = onConfirmDelete) { Text(stringResource(R.string.uploads_delete)) } },
                dismissButton = { TextButton(onClick = onCancel) { Text(stringResource(R.string.cancel)) } },
            )
    }
}

/**
 * Asks before the phone forgets its server, and with it every user's unsent records, which it
 * counts, and says when some are someone else's (docs/modules/work-orders.md, App).
 */
@Composable
fun ForgetDialog(
    uploads: UploadsState,
    onForget: () -> Unit,
    onCancel: () -> Unit,
) {
    val count = russianNumber(uploads.onPhone.toLong())
    val text =
        when {
            uploads.onPhone == 0 -> stringResource(R.string.forget_text)
            uploads.others -> stringResource(R.string.forget_text_uploads_others, count)
            else -> stringResource(R.string.forget_text_uploads, count)
        }
    AlertDialog(
        onDismissRequest = onCancel,
        title = { Text(stringResource(R.string.forget_title)) },
        text = { Text(text) },
        confirmButton = {
            TextButton(onClick = onForget) {
                Text(stringResource(if (uploads.onPhone == 0) R.string.forget_confirm else R.string.forget_confirm_uploads))
            }
        },
        dismissButton = { TextButton(onClick = onCancel) { Text(stringResource(R.string.cancel)) } },
    )
}

/** A request under way, while [working], or what the last one ended with: [notice]. */
@Composable
private fun Progress(
    working: Boolean,
    notice: Notice?,
) {
    if (working) CircularProgressIndicator()
    notice?.let { Text(noticeText(it), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.error) }
}
