package ru.motoservice.crm.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.api.generated.ScanMatch
import ru.motoservice.crm.server.ServerApi
import ru.motoservice.crm.vehicles.VehicleCardState
import ru.motoservice.crm.vehicles.loadVehicleCard

/**
 * The cards of scanned vehicles, read-only (docs/modules/vehicles.md, App): a part of the view
 * model, as [SessionControls] is, which works on the screens in [state]. A card shows its vehicle
 * only once the server has answered; an answer for a card the person has left changes nothing.
 */
class VehicleCards(
    private val scope: CoroutineScope,
    private val account: Account,
    private val connection: () -> ServerApi?,
    private val state: MutableStateFlow<UiState>,
) {
    /** Opens the card of a vehicle the person chose among a scan's matches, which Back returns to. */
    fun open(match: ScanMatch) {
        val matches = state.value.screen as? Screen.ScanResult ?: return
        val card = Screen.VehicleCard(match.id, matches = matches)
        if (state.replace(matches, card)) load(card)
    }

    /** Loads the card that shows again, after it failed to load. */
    fun retry() {
        val failed = state.value.screen as? Screen.VehicleCard ?: return
        if (failed.card !is VehicleCardState.Failed && failed.card != VehicleCardState.Unreachable) return
        val card = failed.copy(card = VehicleCardState.Loading)
        if (state.replace(failed, card)) load(card)
    }

    /** Loads the vehicle [card] shows, as the user signed in may see it, and shows it, if [card] still shows by then. */
    fun load(card: Screen.VehicleCard) {
        val connection = connection()
        if (connection == null) {
            state.replace(card, card.copy(card = VehicleCardState.Unreachable))
            return
        }
        val permissions = (state.value.account as? AccountState.SignedIn)?.permissions
        scope.launch {
            val loaded = loadVehicleCard(account, connection, card.vehicleId, permissions)
            state.replace(card, card.copy(card = loaded))
        }
    }
}
