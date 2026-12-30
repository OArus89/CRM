package ru.motoservice.crm.ui

import android.content.ActivityNotFoundException
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.google.mlkit.vision.barcode.common.Barcode
import ru.motoservice.crm.BuildConfig
import ru.motoservice.crm.R
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.scan.BarcodeScanner
import ru.motoservice.crm.scan.ScannedCode
import ru.motoservice.crm.scan.formatName
import ru.motoservice.crm.update.AppUpdates
import ru.motoservice.crm.update.UpdateCheck
import ru.motoservice.crm.update.UpdateState
import ru.motoservice.crm.update.installPermissionSettings

/** Every screen of the app, switched by [AppViewModel.state]. */
@Composable
fun MotoServiceApp(viewModel: AppViewModel) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val update by viewModel.updates.state.collectAsStateWithLifecycle()
    if (state.screen != Screen.Home) BackHandler(onBack = viewModel::goHome)
    // Back in front: the server may have updated, or the person may have let the app install apps.
    LifecycleResumeEffect(viewModel) {
        viewModel.refreshStatus(quietly = true)
        viewModel.updates.onResume()
        onPauseOrDispose { }
    }
    // Android's confirmation for an update, opened once, whichever screen shows.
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
            viewModel.updates.onConfirmation(shown)
        }
    }
    Scaffold { innerPadding ->
        val modifier = Modifier.fillMaxSize().padding(innerPadding)
        when (val screen = state.screen) {
            // Nothing for the moment the stored pairing takes to read, rather than "not paired".
            Screen.Home -> if (state.loaded) HomeScreen(state, update, viewModel, modifier) else Box(modifier.fillMaxSize())
            Screen.PairingScanner ->
                ScannerScreen(R.string.scan_title_pairing, Barcode.FORMAT_QR_CODE, viewModel::onPairingCode, viewModel::goHome, modifier)
            Screen.CodeScanner ->
                ScannerScreen(R.string.scan_title_code, Barcode.FORMAT_ALL_FORMATS, viewModel::onCode, viewModel::goHome, modifier)
            Screen.Pairing -> Busy(R.string.pairing_progress, modifier)
            is Screen.ScanResult -> ScanResultScreen(screen, viewModel, modifier)
        }
    }
}

@Composable
private fun HomeScreen(
    state: UiState,
    update: UpdateState,
    viewModel: AppViewModel,
    modifier: Modifier,
) {
    Page(modifier) {
        state.notice?.let { Text(stringResource(it), style = MaterialTheme.typography.titleMedium) }
        val server = state.server
        if (server == null) {
            Text(stringResource(R.string.home_not_paired), style = MaterialTheme.typography.headlineSmall)
            Text(stringResource(R.string.home_pair_hint), style = MaterialTheme.typography.bodyLarge)
            WideButton(R.string.home_pair_button, viewModel::startPairing)
        } else {
            PairedServerPanel(server, state, update, viewModel)
        }
        Spacer(Modifier.weight(1f))
        Text(stringResource(R.string.home_version, BuildConfig.VERSION_NAME), style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
private fun PairedServerPanel(
    server: PairedServer,
    state: UiState,
    update: UpdateState,
    viewModel: AppViewModel,
) {
    var confirmForget by rememberSaveable { mutableStateOf(false) }
    val status = state.status
    val check = state.updateCheck
    Text(stringResource(R.string.home_server, server.hosts.first()), style = MaterialTheme.typography.headlineSmall)
    val statusText =
        when (status) {
            ServerStatus.Checking -> stringResource(R.string.home_server_checking)
            is ServerStatus.Online -> stringResource(R.string.home_server_online, status.meta.serverVersion)
            ServerStatus.Offline -> stringResource(R.string.home_server_offline)
            ServerStatus.WrongCertificate -> stringResource(R.string.home_server_wrong_certificate)
        }
    Text(statusText, style = MaterialTheme.typography.bodyLarge)
    UpdatePanel(check, update, viewModel.updates)
    // Below the server's minimum version the app blocks work until it is updated.
    if (!check.required) WideButton(R.string.home_scan_button, viewModel::scanCode)
    if (status !is ServerStatus.Online) WideButton(R.string.home_retry, viewModel::refreshStatus, primary = false)
    WideButton(R.string.home_forget, { confirmForget = true }, primary = false)
    if (confirmForget) {
        AlertDialog(
            onDismissRequest = { confirmForget = false },
            title = { Text(stringResource(R.string.forget_title)) },
            text = { Text(stringResource(R.string.forget_text)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmForget = false
                    viewModel.forgetServer()
                }) { Text(stringResource(R.string.forget_confirm)) }
            },
            dismissButton = { TextButton(onClick = { confirmForget = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

/** A newer app from the server (architecture §8, Clients), and where installing it stands. */
@Composable
private fun UpdatePanel(
    check: UpdateCheck,
    update: UpdateState,
    updates: AppUpdates,
) {
    val offer = check.offer
    when {
        offer == null && check.required -> ErrorText(stringResource(R.string.update_required_unavailable))
        offer == null -> Unit
        check.required -> ErrorText(stringResource(R.string.update_required, offer.versionName))
        else -> Text(stringResource(R.string.update_available, offer.versionName), style = MaterialTheme.typography.bodyLarge)
    }
    when (update) {
        UpdateState.Idle -> {
            if (offer != null) WideButton(R.string.update_button, updates::start)
        }

        UpdateState.NeedsPermission -> {
            val context = LocalContext.current
            Text(stringResource(R.string.update_permission), style = MaterialTheme.typography.bodyLarge)
            WideButton(R.string.open_settings, { context.startActivity(installPermissionSettings(context)) })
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

        is UpdateState.Failed -> {
            ErrorText(stringResource(update.reason))
            if (offer != null) WideButton(R.string.update_button, updates::start)
        }
    }
}

@Composable
private fun ErrorText(text: String) {
    Text(text, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.error)
}

@Composable
private fun ScannerScreen(
    title: Int,
    formats: Int,
    onCode: (ScannedCode) -> Unit,
    onBack: () -> Unit,
    modifier: Modifier,
) {
    Column(modifier) {
        Text(
            stringResource(title),
            style = MaterialTheme.typography.titleLarge,
            modifier = Modifier.padding(start = 24.dp, end = 24.dp, top = 16.dp, bottom = 8.dp),
        )
        BarcodeScanner(formats = formats, onCode = onCode, modifier = Modifier.weight(1f))
        OutlinedButton(onClick = onBack, modifier = Modifier.fillMaxWidth().padding(16.dp).heightIn(min = 56.dp)) {
            Text(stringResource(R.string.back))
        }
    }
}

@Composable
private fun ScanResultScreen(
    screen: Screen.ScanResult,
    viewModel: AppViewModel,
    modifier: Modifier,
) {
    Page(modifier) {
        Text(stringResource(R.string.result_code, screen.code.text), style = MaterialTheme.typography.headlineSmall)
        Text(
            stringResource(R.string.result_format, stringResource(formatName(screen.code.format))),
            style = MaterialTheme.typography.bodyLarge,
        )
        when (val outcome = screen.outcome) {
            ScanOutcome.Resolving -> {
                CircularProgressIndicator()
                Text(stringResource(R.string.result_resolving), style = MaterialTheme.typography.bodyLarge)
            }
            is ScanOutcome.Resolved ->
                if (outcome.resolution.matches.isEmpty()) {
                    Text(stringResource(R.string.result_none), style = MaterialTheme.typography.bodyLarge)
                } else {
                    outcome.resolution.matches.forEach { Text(it.title, style = MaterialTheme.typography.bodyLarge) }
                }
            ScanOutcome.SignInRequired -> Text(stringResource(R.string.result_sign_in), style = MaterialTheme.typography.bodyLarge)
            ScanOutcome.Unreachable ->
                Text(
                    stringResource(R.string.result_unreachable),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.error,
                )
            is ScanOutcome.Failed ->
                Text(
                    stringResource(R.string.result_failed, outcome.code),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.error,
                )
        }
        Spacer(Modifier.weight(1f))
        WideButton(R.string.result_scan_again, viewModel::scanCode)
        WideButton(R.string.back, viewModel::goHome, primary = false)
    }
}

@Composable
private fun Busy(
    text: Int,
    modifier: Modifier,
) {
    Column(
        modifier.padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        CircularProgressIndicator()
        Text(stringResource(text), style = MaterialTheme.typography.bodyLarge)
    }
}

@Composable
private fun Page(
    modifier: Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier.verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
        content = content,
    )
}

/** A full-width button, tall enough for gloved hands. */
@Composable
private fun WideButton(
    text: Int,
    onClick: () -> Unit,
    primary: Boolean = true,
) {
    val modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)
    if (primary) {
        Button(onClick = onClick, modifier = modifier) { Text(stringResource(text)) }
    } else {
        OutlinedButton(onClick = onClick, modifier = modifier) { Text(stringResource(text)) }
    }
}
