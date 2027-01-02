package ru.motoservice.crm.scan

import androidx.annotation.StringRes
import ru.motoservice.crm.R
import ru.motoservice.crm.account.VEHICLES_READ
import ru.motoservice.crm.api.generated.ScanMatch
import ru.motoservice.crm.api.generated.ScanResolution

/** A client's vehicle, as a scan match names its kind of record (ScanMatch.entity). */
const val VEHICLE = "vehicle"

/** The kinds of code the server tells apart (ScanResolution.kind; SCANNED_CODE_KINDS in packages/contracts). */
private const val VIN = "vin"
private const val WORKSHOP_LABEL = "workshop_label"

/** `MS1:<type>:<id>`, whatever the case, as the server reads it (classifyScannedCode in packages/domain). */
private val WORKSHOP_LABEL_TEXT = Regex("""MS1:([a-z][a-z0-9_]{0,31}):([a-z0-9_-]{1,64})""", RegexOption.IGNORE_CASE)

/**
 * The vehicle a scan's [resolution] opens at once: its only match, when that is a vehicle
 * (docs/modules/vehicles.md, App). Several matches are listed to choose from.
 */
fun vehicleToOpen(resolution: ScanResolution): ScanMatch? = resolution.matches.singleOrNull()?.takeIf { it.entity == VEHICLE }

/**
 * What the app says when the scan of [code] matched nothing, by the [kind] of code the server
 * told. A VIN, or a vehicle's workshop label, names a vehicle: none was found, or the user, whose
 * [permissions] lack vehicles.read, may not look for one, since the server then leaves every
 * vehicle out. Any other code matched no record. [permissions]: null until the server has said.
 */
@StringRes
fun noMatchText(
    code: ScannedCode,
    kind: String,
    permissions: Set<String>?,
): Int {
    val namesVehicle = kind == VIN || (kind == WORKSHOP_LABEL && workshopLabelType(code.text) == VEHICLE)
    return when {
        !namesVehicle -> R.string.result_none
        permissions != null && VEHICLES_READ !in permissions -> R.string.vehicle_forbidden
        else -> R.string.result_vehicle_not_found
    }
}

/**
 * The type of record the workshop label [text] names, `MS1:<type>:<id>`, in lowercase, as the
 * server reads it whatever the case (architecture §14); null for a code that is no such label.
 */
fun workshopLabelType(text: String): String? =
    WORKSHOP_LABEL_TEXT
        .matchEntire(text.trim())
        ?.groupValues
        ?.get(1)
        ?.lowercase()
