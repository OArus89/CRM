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
     * The [vehicle] as the server has it, with its newest readings, and the [phone] to call its
     * client on: null when the client has none, or the user may not see clients.
     */
    data class Loaded(
        val vehicle: Vehicle,
        val phone: String?,
    ) : VehicleCardState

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
        VehicleCardState.Loaded(vehicle, dialablePhone(phone))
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
 * The [phone] to call, as typed: the dialer shows it to the person, who calls from there. Null
 * when there is no digit in it to dial.
 */
fun dialablePhone(phone: String?): String? = phone?.trim()?.takeIf { text -> text.any { it in '0'..'9' } }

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
