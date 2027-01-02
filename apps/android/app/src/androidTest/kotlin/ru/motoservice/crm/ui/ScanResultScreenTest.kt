package ru.motoservice.crm.ui

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.google.mlkit.vision.barcode.common.Barcode
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import ru.motoservice.crm.R
import ru.motoservice.crm.api.generated.ScanMatch
import ru.motoservice.crm.api.generated.ScanResolution
import ru.motoservice.crm.scan.ScannedCode
import ru.motoservice.crm.ui.theme.MotoServiceTheme

/** What a scanned VIN or vehicle label resolved to: vehicles to choose from, or none (docs/modules/vehicles.md, App). */
@RunWith(AndroidJUnit4::class)
class ScanResultScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val chosen = mutableListOf<ScanMatch>()

    /** Duplicate VINs are allowed, so one VIN can match two vehicles, which are listed to choose from. */
    @Test
    fun vehiclesThatShareAVinAreListedToChooseFrom() {
        val older = HONDA.copy(id = "v2", title = "Honda CB500X, 2019")
        show(VIN, ScanResolution("vin", listOf(HONDA, older)))

        shows(inRussian(context).resources.getQuantityString(R.plurals.result_vehicles, 2, "2"))
        shows(HONDA.title)
        compose.onNodeWithText(older.title).performScrollTo().performClick()
        assertEquals(listOf(older), chosen)
    }

    @Test
    fun aVinThatMatchedNothingSaysNoVehicleHasIt() {
        show(VIN, ScanResolution("vin", emptyList()))

        shows(context.getString(R.string.result_vehicle_not_found))
    }

    @Test
    fun aVehiclesLabelThatMatchedNothingSaysSoToo() {
        show("MS1:vehicle:01JH8ZQ4", ScanResolution("workshop_label", emptyList()))

        shows(context.getString(R.string.result_vehicle_not_found))
    }

    @Test
    fun withoutVehiclesReadAVinThatMatchedNothingSaysTheUserMayNotSeeVehicles() {
        show(VIN, ScanResolution("vin", emptyList()), permissions = setOf("scan.resolve"))

        shows(context.getString(R.string.vehicle_forbidden))
        compose.onNodeWithText(context.getString(R.string.result_vehicle_not_found)).assertDoesNotExist()
    }

    @Test
    fun anyOtherCodeThatMatchedNothingSaysNoRecordHasIt() {
        show("4607001234562", ScanResolution("barcode", emptyList()))

        shows(context.getString(R.string.result_none))
    }

    private fun show(
        text: String,
        resolution: ScanResolution,
        permissions: Set<String>? = setOf("scan.resolve", "vehicles.read"),
    ) {
        val screen = Screen.ScanResult(ScannedCode(text, Barcode.FORMAT_CODE_39), ScanOutcome.Resolved(resolution))
        compose.setContent {
            MotoServiceTheme { ScanResultScreen(screen, permissions, { chosen.add(it) }, {}, {}, Modifier.fillMaxSize()) }
        }
    }

    private fun shows(text: String) {
        compose.onNodeWithText(text).performScrollTo().assertIsDisplayed()
    }

    private companion object {
        const val VIN = "JH2PC40A0XM000001"
        val HONDA = ScanMatch("vehicle", "v1", "Honda CB500X, 2021")
    }
}
