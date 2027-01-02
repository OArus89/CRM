package ru.motoservice.crm.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.api.generated.ScanMatch
import ru.motoservice.crm.server.ServerApi
import ru.motoservice.crm.vehicles.VehicleCardState
import ru.motoservice.crm.vehicles.loadVehicleCard
import ru.motoservice.crm.vehicles.seenWith
import java.util.concurrent.atomic.AtomicLong

/**
 * The cards of scanned vehicles, read-only (docs/modules/vehicles.md, App): a part of the view
 * model, as [SessionControls] is, which works on the screens in [state]. A card shows its vehicle
 * only once the server has answered. Each load has a token of its own, which the card keeps while it
 * waits: an answer shows only on a card that still waits for that very load, so an answer for a card
 * the person has left, or has opened again since, changes nothing.
 */
class VehicleCards(
    private val scope: CoroutineScope,
    private val account: Account,
    private val connection: () -> ServerApi?,
    private val state: MutableStateFlow<UiState>,
) {
    private val loads = AtomicLong()

    /**
     * Shows what the scan [resolving] resolved to, [outcome], if the person still waits for it: the
     * only vehicle it matched opens at once, and its card loads; otherwise the matches show.
     */
    fun showResolved(
        resolving: Screen.ScanResult,
        outcome: ScanOutcome,
    ) {
        val load = loads.incrementAndGet()
        val shown =
            state.change { screen ->
                resolving.resolved(outcome, load).takeIf { screen is Screen.ScanResult && screen.request == resolving.request }
            }
        if (shown is Screen.VehicleCard) fetch(shown)
    }

    /** Opens the card of a vehicle the person chose among a scan's matches, which Back returns to. */
    fun open(match: ScanMatch) {
        val load = loads.incrementAndGet()
        val card =
            state.change { screen ->
                (screen as? Screen.ScanResult)?.let { Screen.VehicleCard(match.id, matches = it, load = load) }
            }
        if (card is Screen.VehicleCard) fetch(card)
    }

    /** Loads the card that shows again, after it failed to load. */
    fun retry() {
        val load = loads.incrementAndGet()
        val card =
            state.change { screen ->
                (screen as? Screen.VehicleCard)
                    ?.takeIf { it.card is VehicleCardState.Failed || it.card == VehicleCardState.Unreachable }
                    ?.copy(card = VehicleCardState.Loading, load = load)
            }
        if (card is Screen.VehicleCard) fetch(card)
    }

    /** Loads the vehicle [card] shows, as the user signed in may see it. */
    private fun fetch(card: Screen.VehicleCard) {
        val connection = connection()
        if (connection == null) {
            answer(card.load, VehicleCardState.Unreachable)
            return
        }
        val permissions = state.value.permissions
        scope.launch { answer(card.load, loadVehicleCard(account, connection, card.vehicleId, permissions)) }
    }

    /**
     * Shows [loaded] on the card that waits for the load [load], if that card still shows, as the
     * user signed in by then may see it.
     */
    private fun answer(
        load: Long,
        loaded: VehicleCardState,
    ) = state.update { current ->
        val screen = current.screen
        if (screen is Screen.VehicleCard && screen.load == load) {
            current.copy(screen = screen.copy(card = loaded.seenWith(current.permissions)))
        } else {
            current
        }
    }
}

/**
 * Shows the screen that [next] makes of the one showing, if it makes one, in one step, so that
 * nothing shown in between is lost; returns the screen it showed, or null.
 */
private fun MutableStateFlow<UiState>.change(next: (Screen) -> Screen?): Screen? {
    var shown: Screen? = null
    update { current ->
        shown = next(current.screen)
        shown?.let { current.copy(screen = it) } ?: current
    }
    return shown
}
