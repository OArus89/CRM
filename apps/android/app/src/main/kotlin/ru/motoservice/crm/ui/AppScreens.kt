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
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.api.generated.ScanMatch
import ru.motoservice.crm.api.generated.ScanResolution
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.scan.BarcodeScanner
import ru.motoservice.crm.scan.ScannedCode
import ru.motoservice.crm.scan.VEHICLE
import ru.motoservice.crm.scan.formatName
import ru.motoservice.crm.scan.noMatchText
import ru.motoservice.crm.update.UpdateState
import ru.motoservice.crm.vehicles.VehicleCardScreen
import ru.motoservice.crm.vehicles.dial

/** Every screen of the app, switched by [AppViewModel.state]. */
@Composable
fun MotoServiceApp(viewModel: AppViewModel) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val update by viewModel.updates.state.collectAsStateWithLifecycle()
    val session by viewModel.session.state.collectAsStateWithLifecycle()
    if (state.screen != Screen.Home) BackHandler(onBack = viewModel::back)
    // Back in front: the server may have updated, the person may have let the app install apps, or a
    // Keystore that failed may work again.
    LifecycleResumeEffect(viewModel) {
        viewModel.refreshStatus(quietly = true)
        viewModel.updates.onResume()
        viewModel.session.readSecretsAgain()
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
            Screen.Home -> if (state.loaded) HomeScreen(state, update, session, viewModel, modifier) else Box(modifier.fillMaxSize())
            Screen.PairingScanner ->
                ScannerScreen(R.string.scan_title_pairing, Barcode.FORMAT_QR_CODE, viewModel::onPairingCode, viewModel::goHome, modifier)
            Screen.CodeScanner ->
                ScannerScreen(R.string.scan_title_code, Barcode.FORMAT_ALL_FORMATS, viewModel::onCode, viewModel::goHome, modifier)
            Screen.Pairing -> Busy(R.string.pairing_progress, modifier)
            is Screen.DeviceName -> DeviceNameScreen(screen, viewModel::onDeviceName, viewModel::goHome, modifier)
            is Screen.ScanResult ->
                ScanResultScreen(
                    screen,
                    state.permissions,
                    viewModel.vehicles::open,
                    { viewModel.open(Screen.CodeScanner) },
                    viewModel::goHome,
                    modifier,
                )
            is Screen.VehicleCard -> {
                val context = LocalContext.current
                VehicleCardScreen(
                    screen.card,
                    context::dial,
                    viewModel.vehicles::retry,
                    { viewModel.open(Screen.CodeScanner) },
                    viewModel::back,
                    modifier,
                )
            }
            Screen.About -> AboutScreen(viewModel::goHome, modifier)
        }
    }
}

@Composable
private fun HomeScreen(
    state: UiState,
    update: UpdateState,
    session: SessionState,
    viewModel: AppViewModel,
    modifier: Modifier,
) {
    Page(modifier) {
        state.notice?.let { Text(noticeText(it), style = MaterialTheme.typography.titleMedium) }
        val server = state.server
        if (server == null) {
            Text(stringResource(R.string.home_not_paired), style = MaterialTheme.typography.headlineSmall)
            Text(stringResource(R.string.home_pair_hint), style = MaterialTheme.typography.bodyLarge)
            WideButton(R.string.home_pair_button, { viewModel.open(Screen.PairingScanner) })
        } else {
            PairedServerPanel(server, state, update, session, viewModel)
        }
        Spacer(Modifier.weight(1f))
        WideButton(R.string.about_title, { viewModel.open(Screen.About) }, primary = false)
        Text(stringResource(R.string.home_version, BuildConfig.VERSION_NAME), style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
private fun PairedServerPanel(
    server: PairedServer,
    state: UiState,
    update: UpdateState,
    session: SessionState,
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
    if (status !is ServerStatus.Online) WideButton(R.string.home_retry, viewModel::refreshStatus, primary = false)
    // Below the server's minimum version the app blocks work until it is updated; signing out stays.
    when (val account = state.account) {
        is AccountState.SignedOut -> if (!check.required) SignInForm(session, viewModel.session::signIn)
        is AccountState.SignedIn ->
            SignedInPanel(
                account,
                session,
                !check.required && account.mayScan,
                { viewModel.open(Screen.CodeScanner) },
                viewModel.session::signOut,
            )
        // Retrying, or coming back to the app, reads the secrets again. Disconnecting, below, deletes
        // the key with them, for a failure that doesn't pass.
        AccountState.SecretsUnavailable -> {
            Text(stringResource(R.string.account_secrets_unavailable), style = MaterialTheme.typography.titleMedium)
            WideButton(R.string.retry, viewModel.session::readSecretsAgain)
        }
        // Only until the account's state catches up with the server just read or paired.
        is AccountState.Unpaired -> Unit
    }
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

/**
 * What a scanned code resolved to. Vehicles among the matches are listed to open, by the titles the
 * server gave them; other records show their titles. [permissions]: the user's, once the server has
 * said, which decide what a scan that found no vehicle says.
 */
@Composable
internal fun ScanResultScreen(
    screen: Screen.ScanResult,
    permissions: Set<String>?,
    onVehicle: (ScanMatch) -> Unit,
    onScanAgain: () -> Unit,
    onBack: () -> Unit,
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
            is ScanOutcome.Resolved -> Matches(screen.code, outcome.resolution, permissions, onVehicle)
            ScanOutcome.Forbidden -> Text(stringResource(R.string.result_forbidden), style = MaterialTheme.typography.bodyLarge)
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
        WideButton(R.string.result_scan_again, onScanAgain)
        WideButton(R.string.back, onBack, primary = false)
    }
}

/** The records a code matched: vehicles to open, then the rest; or what it means that there are none. */
@Composable
private fun Matches(
    code: ScannedCode,
    resolution: ScanResolution,
    permissions: Set<String>?,
    onVehicle: (ScanMatch) -> Unit,
) {
    if (resolution.matches.isEmpty()) {
        Text(stringResource(noMatchText(code, resolution.kind, permissions)), style = MaterialTheme.typography.bodyLarge)
        return
    }
    val (vehicles, others) = resolution.matches.partition { it.entity == VEHICLE }
    if (vehicles.isNotEmpty()) {
        val count = vehicles.size.toLong()
        Text(russianPluralString(R.plurals.result_vehicles, count, russianNumber(count)), style = MaterialTheme.typography.titleMedium)
        vehicles.forEach { match ->
            OutlinedButton(onClick = { onVehicle(match) }, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) { Text(match.title) }
        }
    }
    others.forEach { Text(it.title, style = MaterialTheme.typography.bodyLarge) }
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
internal fun Page(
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
internal fun WideButton(
    text: Int,
    onClick: () -> Unit,
    primary: Boolean = true,
    enabled: Boolean = true,
) {
    val modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)
    if (primary) {
        Button(onClick = onClick, modifier = modifier, enabled = enabled) { Text(stringResource(text)) }
    } else {
        OutlinedButton(onClick = onClick, modifier = modifier, enabled = enabled) { Text(stringResource(text)) }
    }
}
