package ru.motoservice.crm.vehicles

import android.content.Intent
import android.content.res.Configuration
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import ru.motoservice.crm.R
import ru.motoservice.crm.api.generated.Vehicle
import ru.motoservice.crm.api.generated.VehicleReading
import ru.motoservice.crm.ui.inRussian
import ru.motoservice.crm.ui.theme.MotoServiceTheme
import java.util.Locale

/** The card of a scanned vehicle, read-only, in each of its states (docs/modules/vehicles.md, App). */
@RunWith(AndroidJUnit4::class)
class VehicleCardScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val called = mutableListOf<String>()
    private var retries = 0

    @Test
    fun aLoadedCardShowsTheVehicleItsNewestReadingsAndItsClientToCall() {
        show(VehicleCardState.Loaded(HONDA, PHONE))

        shows(context.getString(R.string.vehicle_title_year, "Honda CB500X", "2021"))
        shows("JH2PC40A0XM000001")
        shows("1234 AB 77")
        shows(reading(context.getString(R.string.reading_km, "12\u00A0345")))
        shows(reading(context.getString(R.string.reading_hours, "123,4")))
        shows("Ivan Petrov")
        shows(PHONE)
        compose.onNodeWithText(context.getString(R.string.vehicle_archived)).assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.vehicle_call)).performScrollTo().performClick()
        assertEquals(listOf(PHONE), called)
    }

    @Test
    fun withoutClientsReadTheCardShowsNoClientAndNoCall() {
        show(VehicleCardState.Loaded(HONDA.copy(clientName = null), phone = null))

        shows("JH2PC40A0XM000001")
        compose.onNodeWithText(context.getString(R.string.vehicle_client)).assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.vehicle_call)).assertDoesNotExist()
    }

    @Test
    fun aClientWithoutAPhoneHasNoCallButton() {
        show(VehicleCardState.Loaded(HONDA, phone = null))

        shows("Ivan Petrov")
        compose.onNodeWithText(context.getString(R.string.vehicle_phone)).assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.vehicle_call)).assertDoesNotExist()
    }

    /** A phone typed as words still shows in its row, with no button that would dial nothing. */
    @Test
    fun aPhoneWithNoNumberShowsWithNoCallButton() {
        show(VehicleCardState.Loaded(HONDA, ASK_THE_WIFE))

        shows(ASK_THE_WIFE)
        shows(context.getString(R.string.vehicle_phone))
        compose.onNodeWithText(context.getString(R.string.vehicle_call)).assertDoesNotExist()
    }

    @Test
    fun aPhoneWithAnExtensionShowsWholeAndDialsTheNumberItStartsWith() {
        val typed = "+7 495 123-45-67 $EXTENSION 12"
        show(VehicleCardState.Loaded(HONDA, typed))

        shows(typed)
        compose.onNodeWithText(context.getString(R.string.vehicle_call)).performScrollTo().performClick()
        assertEquals(listOf("+7 495 123-45-67"), called)
    }

    @Test
    fun anArchivedVehicleSaysSo() {
        show(VehicleCardState.Loaded(HONDA.copy(archivedAt = 1_767_225_600_000), PHONE))

        shows(context.getString(R.string.vehicle_archived))
        shows("JH2PC40A0XM000001")
    }

    /** Miles are counted by the Russian rules, even on a phone in English, and what is missing shows as a dash. */
    @Test
    fun milesTakeTheirRussianFormWhateverThePhonesLanguage() {
        val english = Configuration(context.resources.configuration).apply { setLocale(Locale.ENGLISH) }
        val miles =
            HONDA.copy(
                vin = null,
                mileageUnit = "mi",
                lastMileage = MILEAGE.copy(value = 5, unit = "mi"),
                lastEngineHours = null,
            )
        compose.setContent {
            CompositionLocalProvider(LocalConfiguration provides english) {
                MotoServiceTheme { VehicleCardScreen(VehicleCardState.Loaded(miles, null), { true }, {}, {}, {}, Modifier.fillMaxSize()) }
            }
        }

        val russianForm = inRussian(context).resources.getQuantityString(R.plurals.reading_miles, 5, "5")
        // The form of 5 differs from the one the English rules would pick.
        assertNotEquals(
            context.createConfigurationContext(english).resources.getQuantityString(R.plurals.reading_miles, 5, "5"),
            russianForm,
        )
        shows(reading(russianForm))
        // No VIN and no engine hours.
        compose.onAllNodesWithText(context.getString(R.string.vehicle_value_missing)).assertCountEquals(2)
    }

    @Test
    fun afterTheMileageUnitChangedTheCardSaysThereIsNoneInTheNewUnitYet() {
        show(VehicleCardState.Loaded(HONDA.copy(mileageUnit = "mi", lastMileage = null, hasMileageReadings = true), null))

        shows(context.getString(R.string.vehicle_mileage_none_mi))
    }

    @Test
    fun whileLoadingTheCardShowsNoVehicle() {
        show(VehicleCardState.Loading)

        shows(context.getString(R.string.vehicle_loading))
        compose.onNodeWithText(context.getString(R.string.vehicle_vin)).assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.vehicle_retry)).assertDoesNotExist()
    }

    /** A network error never shows as a card, stale or blank (spec §15, case 11), and the person can try again. */
    @Test
    fun aFailedLoadShowsNoCardAndOffersToTryAgain() {
        show(VehicleCardState.Unreachable)

        shows(context.getString(R.string.vehicle_unreachable))
        compose.onNodeWithText(context.getString(R.string.vehicle_vin)).assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.vehicle_retry)).performScrollTo().performClick()
        assertEquals(1, retries)
    }

    @Test
    fun aServerErrorShowsItsCodeAndOffersToTryAgain() {
        show(VehicleCardState.Failed("INTERNAL"))

        shows(context.getString(R.string.vehicle_failed, "INTERNAL"))
        shows(context.getString(R.string.vehicle_retry))
    }

    @Test
    fun withoutVehiclesReadTheCardSaysSo() {
        show(VehicleCardState.Forbidden)

        shows(context.getString(R.string.vehicle_forbidden))
        compose.onNodeWithText(context.getString(R.string.vehicle_retry)).assertDoesNotExist()
    }

    @Test
    fun aDeviceWithoutADialerSaysSo() {
        show(VehicleCardState.Loaded(HONDA, PHONE), onCall = { false })

        compose.onNodeWithText(context.getString(R.string.vehicle_no_dialer)).assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.vehicle_call)).performScrollTo().performClick()
        shows(context.getString(R.string.vehicle_no_dialer))
    }

    @Test
    fun theCallOpensTheDialerWithThePhoneAndCallsNoOne() {
        val dial = dialIntent(PHONE)

        assertEquals(Intent.ACTION_DIAL, dial.action)
        assertEquals("tel", dial.data?.scheme)
        assertEquals(PHONE, dial.data?.schemeSpecificPart)
    }

    private fun show(
        card: VehicleCardState,
        onCall: (String) -> Boolean = { called.add(it) },
    ) {
        compose.setContent {
            MotoServiceTheme { VehicleCardScreen(card, onCall, { retries++ }, {}, {}, Modifier.fillMaxSize()) }
        }
    }

    /** [value] with the date of the readings here. */
    private fun reading(value: String) = context.getString(R.string.reading_taken_on, value, "01.12.2026")

    private fun shows(text: String) {
        compose.onNodeWithText(text).performScrollTo().assertIsDisplayed()
    }

    private companion object {
        const val PHONE = "+7 926 123-45-67"

        // Russian as phones are typed in the workshop, escaped: Kotlin files hold no Cyrillic
        // (scripts/check-cyrillic.mjs). "ext." and "ask the wife".
        const val EXTENSION = "\u0434\u043e\u0431."
        const val ASK_THE_WIFE = "\u0441\u043f\u0440\u043e\u0441\u0438\u0442\u044c \u0443 \u0436\u0435\u043d\u044b"

        val MILEAGE =
            VehicleReading(
                id = "r1",
                type = "mileage",
                value = 12_345,
                unit = "km",
                takenOn = "2026-12-01",
                reason = null,
                authorId = "u1",
                authorName = "Anna Petrova",
                createdAt = 1,
            )

        /** Synthetic, with the VIN docs/modules/vehicles.md scans. */
        val HONDA =
            Vehicle(
                id = "v1",
                clientId = "c1",
                clientName = "Ivan Petrov",
                category = "motorcycle",
                make = "Honda",
                model = "CB500X",
                year = 2021,
                vin = "JH2PC40A0XM000001",
                registration = "1234 AB 77",
                engineCc = 471,
                color = null,
                mileageUnit = "km",
                notes = null,
                lastMileage = MILEAGE,
                lastEngineHours = MILEAGE.copy(id = "r2", type = "engine_hours", value = 1234, unit = "h", createdAt = 2),
                hasMileageReadings = true,
                archivedAt = null,
                version = 3,
                createdAt = 1,
                updatedAt = 2,
            )
    }
}
