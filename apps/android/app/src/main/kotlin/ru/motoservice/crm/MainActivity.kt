package ru.motoservice.crm

import android.graphics.Color
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.lifecycle.viewmodel.compose.viewModel
import ru.motoservice.crm.ui.AppViewModel
import ru.motoservice.crm.ui.MotoServiceApp
import ru.motoservice.crm.ui.theme.MotoServiceTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // The app is always dark, so the system bar icons stay light even when the phone uses
        // the light theme (the default style would follow the system and draw dark icons).
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        setContent {
            MotoServiceTheme {
                MotoServiceApp(viewModel<AppViewModel>())
            }
        }
    }
}
