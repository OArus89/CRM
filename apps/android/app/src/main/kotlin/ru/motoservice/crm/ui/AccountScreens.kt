package ru.motoservice.crm.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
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

/** A request under way, while [working], or what the last one ended with: [notice]. */
@Composable
private fun Progress(
    working: Boolean,
    notice: Notice?,
) {
    if (working) CircularProgressIndicator()
    notice?.let { Text(noticeText(it), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.error) }
}
