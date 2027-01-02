package ru.motoservice.crm.ui

import android.content.ActivityNotFoundException
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import ru.motoservice.crm.R
import ru.motoservice.crm.update.AppUpdates
import ru.motoservice.crm.update.UpdateCheck
import ru.motoservice.crm.update.UpdateState
import ru.motoservice.crm.update.openInstallPermissionSettings

/**
 * Android's confirmation for an update, opened once [update] asks for it, whichever screen shows;
 * [onConfirmation] learns whether it showed.
 */
@Composable
internal fun UpdateConfirmation(
    update: UpdateState,
    onConfirmation: (shown: Boolean) -> Unit,
) {
    val confirmation = (update as? UpdateState.Confirming)?.confirmation
    if (confirmation != null) {
        val context = LocalContext.current
        LaunchedEffect(confirmation) {
            val shown =
                try {
                    context.startActivity(confirmation)
                    true
                } catch (ignored: ActivityNotFoundException) {
                    false
                }
            onConfirmation(shown)
        }
    }
}

/** A newer app from the server (architecture §8, Clients), and where installing it stands. */
@Composable
internal fun UpdatePanel(
    check: UpdateCheck,
    update: UpdateState,
    updates: AppUpdates,
) {
    val offer = check.offer
    OfferText(check)
    when (update) {
        UpdateState.Idle -> {
            if (offer != null) WideButton(R.string.update_button, updates::start)
        }

        UpdateState.NeedsPermission -> {
            val context = LocalContext.current
            Text(stringResource(R.string.update_permission), style = MaterialTheme.typography.bodyLarge)
            WideButton(R.string.open_settings, { if (!openInstallPermissionSettings(context)) updates.onSettingsMissing() })
        }

        is UpdateState.Downloading -> {
            val progress = update.progress
            if (progress == null) {
                LinearProgressIndicator(Modifier.fillMaxWidth())
            } else {
                LinearProgressIndicator({ progress }, Modifier.fillMaxWidth())
            }
            Text(stringResource(R.string.update_downloading), style = MaterialTheme.typography.bodyLarge)
        }

        UpdateState.Installing, is UpdateState.Confirming -> {
            Text(stringResource(R.string.update_confirm), style = MaterialTheme.typography.bodyLarge)
        }

        is UpdateState.AwaitingConfirmation -> {
            Text(stringResource(R.string.update_confirm), style = MaterialTheme.typography.bodyLarge)
            WideButton(R.string.update_confirm_again, updates::confirmAgain)
        }

        is UpdateState.Failed -> {
            ErrorText(stringResource(update.reason))
            if (offer != null) WideButton(R.string.update_button, updates::start)
        }
    }
}

/** What the server offers, and whether the app must take it. */
@Composable
private fun OfferText(check: UpdateCheck) {
    val offer = check.offer
    when {
        offer == null && check.required -> ErrorText(stringResource(R.string.update_required_unavailable))
        offer == null -> Unit
        check.required -> ErrorText(stringResource(R.string.update_required, offer.versionName))
        else -> Text(stringResource(R.string.update_available, offer.versionName), style = MaterialTheme.typography.bodyLarge)
    }
}

@Composable
private fun ErrorText(text: String) {
    Text(text, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.error)
}
