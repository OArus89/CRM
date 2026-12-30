package ru.motoservice.crm.scan

import android.Manifest
import android.content.pm.PackageManager
import android.media.AudioManager
import android.media.ToneGenerator
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.ImageAnalysis
import androidx.camera.mlkit.vision.MlKitAnalyzer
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
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import ru.motoservice.crm.R

private const val BEEP_VOLUME = 80
private const val BEEP_MILLISECONDS = 120

/**
 * The rear camera, reading codes of [formats] with ML Kit's bundled model, so it works without
 * Google Play services (architecture §14). Reports the first code it reads to [onCode], once, with a
 * vibration and a beep. Asks for the camera permission when it has none.
 */
@Composable
fun BarcodeScanner(
    formats: Int,
    onCode: (ScannedCode) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var permitted by remember {
        mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    }
    val askForCamera =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted -> permitted = granted }
    LaunchedEffect(Unit) {
        if (!permitted) askForCamera.launch(Manifest.permission.CAMERA)
    }
    if (permitted) {
        CameraPreview(formats, onCode, modifier)
    } else {
        Column(
            modifier = modifier.fillMaxSize().padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        ) {
            Text(stringResource(R.string.scan_camera_needed), style = MaterialTheme.typography.bodyLarge)
            Button(
                onClick = { askForCamera.launch(Manifest.permission.CAMERA) },
                modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp),
            ) {
                Text(stringResource(R.string.scan_allow_camera))
            }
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
    val controller = remember { LifecycleCameraController(context) }
    var torch by remember { mutableStateOf(false) }

    DisposableEffect(lifecycleOwner, formats) {
        val scanner = BarcodeScanning.getClient(BarcodeScannerOptions.Builder().setBarcodeFormats(formats).build())
        val beep = ToneGenerator(AudioManager.STREAM_NOTIFICATION, BEEP_VOLUME)
        val mainThread = ContextCompat.getMainExecutor(context)
        var delivered = false
        controller.setImageAnalysisAnalyzer(
            mainThread,
            MlKitAnalyzer(listOf(scanner), ImageAnalysis.COORDINATE_SYSTEM_ORIGINAL, mainThread) { result ->
                val barcode = result.getValue(scanner)?.firstOrNull { it.rawValue != null }
                val text = barcode?.rawValue
                if (!delivered && text != null) {
                    delivered = true
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    beep.startTone(ToneGenerator.TONE_PROP_BEEP, BEEP_MILLISECONDS)
                    currentOnCode(ScannedCode(text, barcode.format))
                }
            },
        )
        controller.bindToLifecycle(lifecycleOwner)
        onDispose {
            controller.unbind()
            controller.clearImageAnalysisAnalyzer()
            scanner.close()
            beep.release()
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
