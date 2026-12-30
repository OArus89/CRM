package ru.motoservice.crm.scan

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.media.ToneGenerator
import android.net.Uri
import android.provider.Settings
import android.util.Size
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.mlkit.vision.MlKitAnalyzer
import androidx.camera.view.CameraController
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import ru.motoservice.crm.R

private const val BEEP_VOLUME = 80
private const val BEEP_MILLISECONDS = 120

/**
 * The frames ML Kit reads, in the sensor's landscape coordinates: about 1080 px across a portrait
 * screen. A 17-character Code 39 VIN label across the frame then gets 3 to 4 px per module, where ML
 * Kit needs at least 2; CameraX's default, 640 × 480, would leave it under 2. A phone without such
 * frames gets the closest smaller ones.
 */
private val ANALYSIS_SIZE = Size(1920, 1080)

/**
 * The rear camera, reading codes of [formats] with ML Kit's bundled model, so it works without
 * Google Play services (architecture §14). Reports the first code it can trust ([ReadConfirmation])
 * to [onCode], once, with a vibration and a beep. Asks for the camera permission when it has none,
 * and sends the user to Settings once the system no longer asks.
 */
@Composable
fun BarcodeScanner(
    formats: Int,
    onCode: (ScannedCode) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val activity = LocalActivity.current
    var permitted by remember { mutableStateOf(cameraPermitted(context)) }
    // Denied for good ("don't ask again", or twice on Android 11 and later): the system answers at
    // once without asking, and only Settings can allow the camera.
    var blocked by remember { mutableStateOf(false) }
    val askForCamera =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            permitted = granted
            blocked = !granted &&
                activity != null &&
                !ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.CAMERA)
        }
    LaunchedEffect(Unit) {
        if (!permitted) askForCamera.launch(Manifest.permission.CAMERA)
    }
    // Back from Settings, the camera may be allowed.
    LifecycleResumeEffect(Unit) {
        permitted = cameraPermitted(context)
        onPauseOrDispose {}
    }
    when {
        permitted -> {
            CameraPreview(formats, onCode, modifier)
        }

        blocked -> {
            PermissionPanel(R.string.scan_camera_blocked, R.string.scan_open_settings, modifier) {
                val appSettings = Uri.fromParts("package", context.packageName, null)
                context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, appSettings))
            }
        }

        else -> {
            PermissionPanel(R.string.scan_camera_needed, R.string.scan_allow_camera, modifier) {
                askForCamera.launch(Manifest.permission.CAMERA)
            }
        }
    }
}

private fun cameraPermitted(context: Context) =
    ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

@Composable
private fun PermissionPanel(
    @StringRes message: Int,
    @StringRes action: Int,
    modifier: Modifier,
    onAction: () -> Unit,
) {
    Column(
        modifier = modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
    ) {
        Text(stringResource(message), style = MaterialTheme.typography.bodyLarge)
        Button(onClick = onAction, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
            Text(stringResource(action))
        }
    }
}

@Composable
private fun CameraPreview(
    formats: Int,
    onCode: (ScannedCode) -> Unit,
    modifier: Modifier,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val haptics = LocalHapticFeedback.current
    val currentOnCode by rememberUpdatedState(onCode)
    val controller = remember { scanningController(context) }
    var torch by remember { mutableStateOf(false) }

    DisposableEffect(lifecycleOwner, formats) {
        val scanner = BarcodeScanning.getClient(BarcodeScannerOptions.Builder().setBarcodeFormats(formats).build())
        // A phone short of audio resources refuses a tone generator; the vibration still confirms a read.
        val beep = runCatching { ToneGenerator(AudioManager.STREAM_NOTIFICATION, BEEP_VOLUME) }.getOrNull()
        val mainThread = ContextCompat.getMainExecutor(context)
        val confirmation = ReadConfirmation()
        var delivered = false
        controller.setImageAnalysisAnalyzer(
            mainThread,
            MlKitAnalyzer(listOf(scanner), ImageAnalysis.COORDINATE_SYSTEM_ORIGINAL, mainThread) { result ->
                val barcode = result.getValue(scanner)?.firstOrNull { it.rawValue != null }
                val text = barcode?.rawValue
                val code = if (delivered || text == null) null else confirmation.offer(ScannedCode(text, barcode.format))
                if (code != null) {
                    delivered = true
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    beep?.startTone(ToneGenerator.TONE_PROP_BEEP, BEEP_MILLISECONDS)
                    currentOnCode(code)
                }
            },
        )
        controller.bindToLifecycle(lifecycleOwner)
        onDispose {
            controller.unbind()
            controller.clearImageAnalysisAnalyzer()
            scanner.close()
            beep?.release()
        }
    }

    Box(modifier.fillMaxSize()) {
        AndroidView(
            factory = { PreviewView(it).apply { this.controller = controller } },
            modifier = Modifier.fillMaxSize(),
        )
        FilledTonalButton(
            onClick = {
                torch = !torch
                controller.enableTorch(torch)
            },
            modifier = Modifier.align(Alignment.BottomCenter).padding(24.dp).heightIn(min = 56.dp),
        ) {
            Text(stringResource(if (torch) R.string.scan_torch_off else R.string.scan_torch_on))
        }
    }
}

/** The camera: a preview, and frames of [ANALYSIS_SIZE] for ML Kit. No photos, which would take a third stream. */
private fun scanningController(context: Context) =
    LifecycleCameraController(context).apply {
        setEnabledUseCases(CameraController.IMAGE_ANALYSIS)
        imageAnalysisResolutionSelector =
            ResolutionSelector
                .Builder()
                .setResolutionStrategy(ResolutionStrategy(ANALYSIS_SIZE, ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER))
                .build()
    }
