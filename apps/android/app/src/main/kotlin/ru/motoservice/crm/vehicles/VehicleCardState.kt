package ru.motoservice.crm.vehicles

import androidx.annotation.StringRes
import ru.motoservice.crm.R
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.CLIENTS_READ
import ru.motoservice.crm.account.VEHICLES_READ
import ru.motoservice.crm.api.ApiException
import ru.motoservice.crm.api.generated.Vehicle
import ru.motoservice.crm.server.ServerApi
import java.io.IOException

/** What a vehicle's card shows: the vehicle, once it has loaded, or why it hasn't. */
sealed interface VehicleCardState {
    data object Loading : VehicleCardState

    /**
     * The [vehicle] as the server has it, with its newest readings, and its client's [phone] as
     * typed, which the card shows: null when the client has none, or the user may not see clients.
     */
    data class Loaded(
        val vehicle: Vehicle,
        val phone: String?,
    ) : VehicleCardState {
        /** What the call button dials: the number [phone] starts with; null when there is none to dial. */
        val dialNumber: String? get() = phone?.let(::leadingNumber)
    }

    /** The user signed in may not see vehicles (vehicles.read). */
    data object Forbidden : VehicleCardState

    /** No host answered. */
    data object Unreachable : VehicleCardState

    /** The server refused with the API error [code]. */
    data class Failed(
        val code: String,
    ) : VehicleCardState
}

/**
 * Loads the card of the vehicle [vehicleId], read-only (docs/modules/vehicles.md, App): the vehicle
 * with its newest readings, and its client's phone for a user who may see clients. A user whose
 * [permissions] lack vehicles.read isn't sent to the server, which would refuse; [permissions] is
 * null until the server has said. The card loads whole or not at all: a client that fails to load
 * fails the card, so that no phone is missing from it unsaid.
 */
suspend fun loadVehicleCard(
    account: Account,
    connection: ServerApi,
    vehicleId: String,
    permissions: Set<String>?,
): VehicleCardState {
    if (permissions != null && VEHICLES_READ !in permissions) return VehicleCardState.Forbidden
    return try {
        val vehicle = account.call(connection) { it.getVehicle(vehicleId) }
        // The server names the client only to a user with clients.read, who may see its phone too.
        val mayCall = vehicle.clientName != null && (permissions == null || CLIENTS_READ in permissions)
        val phone = if (mayCall) clientPhone(account, connection, vehicle.clientId) else null
        VehicleCardState.Loaded(vehicle, phone?.trim()?.takeIf { it.isNotEmpty() }).seenWith(permissions)
    } catch (error: ApiException) {
        // A revoked phone or an ended session takes the person Home, which says why.
        if (error.code == ApiException.FORBIDDEN) VehicleCardState.Forbidden else VehicleCardState.Failed(error.code)
    } catch (ignored: IOException) {
        VehicleCardState.Unreachable
    }
}

/** The phone of the client [clientId], as typed; null once the server no longer shows the user clients. */
private suspend fun clientPhone(
    account: Account,
    connection: ServerApi,
    clientId: String,
): String? =
    try {
        account.call(connection) { it.getClient(clientId) }.phone
    } catch (error: ApiException) {
        if (error.code == ApiException.FORBIDDEN) null else throw error
    }

/**
 * The card as a user with [permissions] may see it, once the server has said: without clients.read,
 * no client's name and no phone.
 */
fun VehicleCardState.seenWith(permissions: Set<String>?): VehicleCardState =
    if (this is VehicleCardState.Loaded && permissions != null && CLIENTS_READ !in permissions) {
        VehicleCardState.Loaded(vehicle.copy(clientName = null), phone = null)
    } else {
        this
    }

/**
 * The number that [phone] starts with, for the dialer, where the person calls from: a phone typed
 * with an extension after it, or with a second number, dials the first number. Null when [phone]
 * starts with no number.
 */
fun leadingNumber(phone: String): String? = LEADING_NUMBER.find(phone.trim())?.value

/** A number to dial: an optional plus, then digits, spaces, brackets, hyphens and dots, up to a last digit. */
private val LEADING_NUMBER = Regex("""^\+?[\d\s()\-.]*\d""")

/** The name of a vehicle [category], as the server codes it: one the app doesn't know is named as other (docs/modules/vehicles.md). */
@StringRes
fun categoryName(category: String): Int =
    when (category) {
        "motorcycle" -> R.string.category_motorcycle
        "scooter" -> R.string.category_scooter
        "atv" -> R.string.category_atv
        "snowmobile" -> R.string.category_snowmobile
        else -> R.string.category_other
    }
