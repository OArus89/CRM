package ru.motoservice.crm.ui

import com.google.mlkit.vision.barcode.common.Barcode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.account.DeviceSecrets
import ru.motoservice.crm.account.FakeCipher
import ru.motoservice.crm.account.MemoryNotices
import ru.motoservice.crm.account.MemoryServers
import ru.motoservice.crm.account.MemorySlots
import ru.motoservice.crm.account.MockServer
import ru.motoservice.crm.account.SignedInUser
import ru.motoservice.crm.account.UnreachableServer
import ru.motoservice.crm.api.generated.MotoServiceApi
import ru.motoservice.crm.api.generated.ScanMatch
import ru.motoservice.crm.api.generated.ScanResolution
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.scan.ScannedCode
import ru.motoservice.crm.server.ServerApi
import ru.motoservice.crm.vehicles.VehicleCardState
import ru.motoservice.crm.vehicles.answer
import ru.motoservice.crm.vehicles.clientJson
import ru.motoservice.crm.vehicles.errorJson
import ru.motoservice.crm.vehicles.vehicleJson

/** Opening a scanned vehicle's card, and what its answer changes once it comes (docs/modules/vehicles.md, App). */
class VehicleCardsTest {
    private val mock = MockWebServer()
    private val secrets = DeviceSecrets(MemorySlots(), FakeCipher())
    private val servers = MemoryServers()
    private val account =
        Account(servers, secrets, wipeCache = {}, dropUploads = { 0 }, notices = MemoryNotices(), io = Dispatchers.Unconfined)
    private val matches = Screen.ScanResult(CODE, ScanOutcome.Resolved(ScanResolution("vin", listOf(HONDA, OLDER_HONDA))), request = 1)
    private val state = MutableStateFlow(UiState(loaded = true, screen = matches, account = signedIn(MECHANIC)))
    private var connection: ServerApi? = null
    private val loads = SupervisorJob()
    private val cards = VehicleCards(CoroutineScope(Dispatchers.Unconfined + loads), account, { connection }, state)

    @Before
    fun start() {
        mock.start()
        connection = MockServer(mock)
        servers.server = PairedServer(byteArrayOf(1, 2, 3), 8443, listOf("192.168.1.10"))
        secrets.saveCredential("device-credential-1")
        secrets.saveSession("session-token-1", "u1")
        runBlocking { account.load() }
    }

    @After
    fun stop() {
        mock.close()
    }

    @Test
    fun `the vehicle chosen among the matches opens, loading, then shows once the server answers, and Back returns to the matches`() {
        val gate = CompletableDeferred<Unit>()
        connection = Gated(MockServer(mock), gate)
        mock.answer(200, vehicleJson(id = "v2", clientName = null))

        cards.open(OLDER_HONDA)

        val opened = state.value.screen as Screen.VehicleCard
        assertEquals(Screen.VehicleCard("v2", VehicleCardState.Loading, matches, load = opened.load), opened)
        gate.complete(Unit)
        settle()
        val card = state.value.screen as Screen.VehicleCard
        assertEquals("v2", (card.card as VehicleCardState.Loaded).vehicle.id)
        assertEquals("/api/v1/vehicles/v2", mock.takeRequest().url.encodedPath)
        assertEquals(matches, card.backTo)
    }

    @Test
    fun `a late answer changes nothing on the same card opened again, which waits for its own`() {
        val first = CompletableDeferred<Unit>()
        val second = CompletableDeferred<Unit>()
        // The first load's answer, which the card must never show, then the second's.
        mock.answer(500, errorJson("INTERNAL"))
        mock.answer(200, vehicleJson(id = "v2", clientName = null))
        connection = Gated(MockServer(mock), first)
        cards.open(OLDER_HONDA)
        val firstCard = state.value.screen as Screen.VehicleCard
        val firstLoad = loads.children.single()

        // Back to the matches, and the same vehicle again: a card equal to the first but for its load.
        state.update { it.copy(screen = firstCard.backTo) }
        connection = Gated(MockServer(mock), second)
        cards.open(OLDER_HONDA)
        val secondCard = state.value.screen as Screen.VehicleCard
        assertEquals(firstCard.copy(load = secondCard.load), secondCard)
        assertNotEquals(firstCard.load, secondCard.load)

        first.complete(Unit)
        runBlocking { withTimeout(TIMEOUT_MILLIS) { firstLoad.join() } }
        assertEquals(1, mock.requestCount)
        assertEquals(secondCard, state.value.screen)

        second.complete(Unit)
        settle()
        val loaded = (state.value.screen as Screen.VehicleCard).card
        assertEquals("v2", (loaded as VehicleCardState.Loaded).vehicle.id)
    }

    @Test
    fun `a scan that matched one vehicle opens its card, and loads it`() {
        val resolving = Screen.ScanResult(CODE, ScanOutcome.Resolving, request = 4)
        state.value = state.value.copy(screen = resolving)
        mock.answer(200, vehicleJson(clientName = null))

        cards.showResolved(resolving, ScanOutcome.Resolved(ScanResolution("vin", listOf(HONDA))))
        settle()

        val card = state.value.screen as Screen.VehicleCard
        assertEquals("v1", (card.card as VehicleCardState.Loaded).vehicle.id)
        assertEquals("/api/v1/vehicles/v1", mock.takeRequest().url.encodedPath)
        // A card a scan opened at once goes Home on Back, as any scan's result does.
        assertEquals(Screen.Home, card.backTo)
    }

    @Test
    fun `a scan that matched several vehicles shows them, and loads none`() {
        val resolving = Screen.ScanResult(CODE, ScanOutcome.Resolving, request = 4)
        state.value = state.value.copy(screen = resolving)
        val several = ScanOutcome.Resolved(ScanResolution("vin", listOf(HONDA, OLDER_HONDA)))

        cards.showResolved(resolving, several)
        settle()

        assertEquals(resolving.copy(outcome = several), state.value.screen)
        assertEquals(0, mock.requestCount)
    }

    @Test
    fun `an answer for a scan the person no longer waits for changes nothing`() {
        val first = Screen.ScanResult(CODE, ScanOutcome.Resolving, request = 4)
        // The same code scanned again: a screen equal to the first but for its request.
        val again = first.copy(request = 5)
        state.value = state.value.copy(screen = again)
        val one = ScanOutcome.Resolved(ScanResolution("vin", listOf(HONDA)))

        cards.showResolved(first, one)
        settle()
        assertEquals(again, state.value.screen)

        state.value = state.value.copy(screen = Screen.Home)
        cards.showResolved(again, one)
        settle()
        assertEquals(Screen.Home, state.value.screen)
        assertEquals(0, mock.requestCount)
    }

    @Test
    fun `a card whose user loses clients read while it loads shows no client`() {
        state.value = state.value.copy(account = signedIn(MECHANIC + "clients.read"))
        val gate = CompletableDeferred<Unit>()
        connection = Gated(MockServer(mock), gate)
        mock.answer(200, vehicleJson())
        mock.answer(200, clientJson(phone = "\"+7 926 123-45-67\""))
        cards.open(HONDA)

        state.update { it.withAccount(signedIn(MECHANIC)) }
        gate.complete(Unit)
        settle()

        // Asked for under the permissions of then, shown as those of now.
        assertEquals(2, mock.requestCount)
        val loaded = (state.value.screen as Screen.VehicleCard).card as VehicleCardState.Loaded
        assertNull(loaded.vehicle.clientName)
        assertNull(loaded.phone)
    }

    @Test
    fun `an answer for a card the person has left changes nothing`() {
        val gate = CompletableDeferred<Unit>()
        connection = Gated(MockServer(mock), gate)
        mock.answer(200, vehicleJson(id = "v2", clientName = null))
        cards.open(OLDER_HONDA)

        state.value = state.value.copy(screen = Screen.Home)
        gate.complete(Unit)
        settle()

        assertEquals(1, mock.requestCount)
        assertEquals(Screen.Home, state.value.screen)
    }

    @Test
    fun `a card that failed to load loads again on retry, and only then`() {
        connection = UnreachableServer
        cards.open(HONDA)
        settle()
        assertEquals(VehicleCardState.Unreachable, (state.value.screen as Screen.VehicleCard).card)

        connection = MockServer(mock)
        mock.answer(500, errorJson("INTERNAL"))
        cards.retry()
        settle()
        assertEquals(VehicleCardState.Failed("INTERNAL"), (state.value.screen as Screen.VehicleCard).card)

        mock.answer(200, vehicleJson(clientName = null))
        cards.retry()
        settle()
        val loaded = (state.value.screen as Screen.VehicleCard).card
        assertEquals("v1", (loaded as VehicleCardState.Loaded).vehicle.id)

        // A card that shows its vehicle isn't loaded again.
        cards.retry()
        settle()
        assertEquals(2, mock.requestCount)
        assertEquals(loaded, (state.value.screen as Screen.VehicleCard).card)
    }

    @Test
    fun `the user's permissions decide before any request`() {
        state.value = state.value.copy(account = signedIn(setOf("scan.resolve")))

        cards.open(HONDA)
        settle()

        assertEquals(VehicleCardState.Forbidden, (state.value.screen as Screen.VehicleCard).card)
        assertEquals(0, mock.requestCount)
    }

    @Test
    fun `without a connection the card shows the server unreachable, never a blank card`() {
        connection = null

        cards.open(HONDA)

        assertEquals(VehicleCardState.Unreachable, (state.value.screen as Screen.VehicleCard).card)
    }

    @Test
    fun `nothing opens from a screen other than the matches`() {
        state.value = state.value.copy(screen = Screen.Home)

        cards.open(HONDA)
        cards.retry()

        assertEquals(Screen.Home, state.value.screen)
        assertEquals(0, mock.requestCount)
    }

    @Test
    fun `Back leads from a card opened at once, and from any other screen, Home`() {
        assertEquals(Screen.Home, Screen.VehicleCard("v1").backTo)
        assertEquals(Screen.Home, matches.backTo)
        assertEquals(Screen.Home, Screen.CodeScanner.backTo)
    }

    /** Waits for every load started to finish. */
    private fun settle() = runBlocking { withTimeout(TIMEOUT_MILLIS) { loads.children.toList().joinAll() } }

    /** [server], once [gate] opens: an answer the test lets come when it says. */
    private class Gated(
        private val server: ServerApi,
        private val gate: CompletableDeferred<Unit>,
    ) : ServerApi {
        override suspend fun <T> call(
            headers: Map<String, String>,
            request: suspend (MotoServiceApi) -> T,
        ): T {
            gate.await()
            return server.call(headers, request)
        }
    }

    private companion object {
        const val TIMEOUT_MILLIS = 10_000L
        val CODE = ScannedCode("JH2PC40A0XM000001", Barcode.FORMAT_CODE_39)
        val HONDA = ScanMatch("vehicle", "v1", "Honda CB500X, 2021")
        val OLDER_HONDA = ScanMatch("vehicle", "v2", "Honda CB500X, 2019")

        /** The mechanic's preset: vehicles, but no clients. */
        val MECHANIC = setOf("scan.resolve", "vehicles.read")

        fun signedIn(permissions: Set<String>) = AccountState.SignedIn(SignedInUser("u1", "Anna Petrova", permissions))
    }
}
