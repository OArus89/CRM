package ru.motoservice.crm.vehicles

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import ru.motoservice.crm.R
import ru.motoservice.crm.api.generated.Vehicle
import ru.motoservice.crm.api.generated.VehicleReading
import ru.motoservice.crm.ui.Page
import ru.motoservice.crm.ui.WideButton
import ru.motoservice.crm.ui.russianDate
import ru.motoservice.crm.ui.russianNumber
import ru.motoservice.crm.ui.russianPluralString
import ru.motoservice.crm.ui.russianTenths

/** The units of readings (VehicleReading.type and unit, Vehicle.mileageUnit). */
private const val ENGINE_HOURS = "engine_hours"
private const val KM = "km"
private const val MI = "mi"

/**
 * A vehicle's card, read-only, as a scan opens it (docs/modules/vehicles.md, App): the make, model
 * and year, the VIN and plate, the newest readings, and the client with a button to call, for a user
 * who may see clients. It shows only once the server has answered: while loading, or after a
 * failure, there is no card, and a failure offers to try again. [onCall] opens the dialer on a
 * phone, and says whether there was one. Each event is a lambda of its own, as Compose hoists
 * them: an object around them would say no more.
 */
@Suppress("LongParameterList")
@Composable
internal fun VehicleCardScreen(
    card: VehicleCardState,
    onCall: (phone: String) -> Boolean,
    onRetry: () -> Unit,
    onScanAgain: () -> Unit,
    onBack: () -> Unit,
    modifier: Modifier,
) {
    Page(modifier) {
        when (card) {
            VehicleCardState.Loading -> {
                CircularProgressIndicator()
                Text(stringResource(R.string.vehicle_loading), style = MaterialTheme.typography.bodyLarge)
            }
            is VehicleCardState.Loaded -> VehicleDetails(card, onCall)
            VehicleCardState.Forbidden -> Text(stringResource(R.string.vehicle_forbidden), style = MaterialTheme.typography.bodyLarge)
            VehicleCardState.Unreachable -> LoadFailure(stringResource(R.string.vehicle_unreachable), onRetry)
            is VehicleCardState.Failed -> LoadFailure(stringResource(R.string.vehicle_failed, card.code), onRetry)
        }
        Spacer(Modifier.weight(1f))
        WideButton(R.string.result_scan_again, onScanAgain, primary = false)
        WideButton(R.string.back, onBack, primary = false)
    }
}

@Composable
private fun VehicleDetails(
    card: VehicleCardState.Loaded,
    onCall: (phone: String) -> Boolean,
) {
    val vehicle = card.vehicle
    Text(vehicleTitle(vehicle), style = MaterialTheme.typography.headlineSmall)
    if (vehicle.archivedAt != null) {
        Text(
            stringResource(R.string.vehicle_archived),
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.error,
        )
    }
    Field(R.string.vehicle_vin, vehicle.vin)
    Field(R.string.vehicle_registration, vehicle.registration)
    Field(R.string.vehicle_mileage, mileageText(vehicle))
    Field(R.string.vehicle_engine_hours, vehicle.lastEngineHours?.let { readingText(it) })
    vehicle.clientName?.let { Field(R.string.vehicle_client, it) }
    card.phone?.let { phone ->
        Field(R.string.vehicle_phone, phone)
        var noDialer by remember(phone) { mutableStateOf(false) }
        WideButton(R.string.vehicle_call, { noDialer = !onCall(phone) })
        if (noDialer) {
            Text(
                stringResource(R.string.vehicle_no_dialer),
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.error,
            )
        }
    }
}

@Composable
private fun LoadFailure(
    message: String,
    onRetry: () -> Unit,
) {
    Text(message, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.error)
    WideButton(R.string.vehicle_retry, onRetry)
}

/** A value of the card under its [label], which a screen reader reads with it; a dash when there is none. */
@Composable
private fun Field(
    @StringRes label: Int,
    value: String?,
) {
    Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}) {
        Text(stringResource(label), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(
            value?.takeIf { it.isNotBlank() } ?: stringResource(R.string.vehicle_value_missing),
            style = MaterialTheme.typography.titleLarge,
        )
    }
}

/** The make, model and year, «Honda CB500X, 2021», as the web's card titles it; the category stands in for a missing make and model. */
@Composable
private fun vehicleTitle(vehicle: Vehicle): String {
    val category = stringResource(categoryName(vehicle.category))
    val name = listOfNotNull(vehicle.make, vehicle.model).filter { it.isNotBlank() }.joinToString(" ").ifEmpty { category }
    val year = vehicle.year ?: return name
    return stringResource(R.string.vehicle_title_year, name, year.toString())
}

/**
 * The newest mileage in the vehicle's unit. Readings in a former unit are no newest mileage
 * (docs/modules/vehicles.md, Mileage unit): the card then says there are none in this one yet.
 */
@Composable
private fun mileageText(vehicle: Vehicle): String? {
    val newest = vehicle.lastMileage
    return when {
        newest != null -> readingText(newest)
        !vehicle.hasMileageReadings -> null
        vehicle.mileageUnit == KM -> stringResource(R.string.vehicle_mileage_none_km)
        vehicle.mileageUnit == MI -> stringResource(R.string.vehicle_mileage_none_mi)
        else -> null
    }
}

/** A reading with its unit and date, the Russian way, as the web's card shows it: 12 345 km, 123,4 h, 01.12.2026. */
@Composable
private fun readingText(reading: VehicleReading): String {
    val value =
        when {
            // Engine hours are held in tenths of an hour.
            reading.type == ENGINE_HOURS -> stringResource(R.string.reading_hours, russianTenths(reading.value))
            reading.unit == KM -> stringResource(R.string.reading_km, russianNumber(reading.value))
            reading.unit == MI -> russianPluralString(R.plurals.reading_miles, reading.value, russianNumber(reading.value))
            else -> stringResource(R.string.reading_in_unit, russianNumber(reading.value), reading.unit)
        }
    return stringResource(R.string.reading_taken_on, value, russianDate(reading.takenOn))
}

/** The dialer with [phone] filled in, for the person to call from there: the app needs no CALL_PHONE permission. */
internal fun dialIntent(phone: String): Intent = Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", phone, null))

/** Opens the dialer on [phone]; false when there is none, as on a tablet without a phone app. */
internal fun Context.dial(phone: String): Boolean =
    try {
        startActivity(dialIntent(phone))
        true
    } catch (ignored: ActivityNotFoundException) {
        false
    }
