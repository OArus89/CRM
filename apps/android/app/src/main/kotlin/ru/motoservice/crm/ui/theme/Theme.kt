package ru.motoservice.crm.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// Dark graphite and black with red accents (CLAUDE.md, Product).
private val motoServiceColors =
    darkColorScheme(
        primary = Color(0xFFE53935),
        onPrimary = Color(0xFFFFFFFF),
        secondary = Color(0xFFB71C1C),
        onSecondary = Color(0xFFFFFFFF),
        background = Color(0xFF121212),
        onBackground = Color(0xFFECECEC),
        surface = Color(0xFF1C1C1C),
        onSurface = Color(0xFFECECEC),
        error = Color(0xFFFF6E6E),
    )

@Composable
fun MotoServiceTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = motoServiceColors, content = content)
}
