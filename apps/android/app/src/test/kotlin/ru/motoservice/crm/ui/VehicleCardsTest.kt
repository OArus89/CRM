package ru.motoservice.crm.ui

import com.google.mlkit.vision.barcode.common.Barcode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.account.DeviceSecrets
import ru.motoservice.crm.account.FakeCipher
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
import ru.motoservice.crm.vehicles.errorJson
import ru.motoservice.crm.vehicles.vehicleJson

/** Opening a scanned vehicle's card, and what its answer changes once it comes (docs/modules/vehicles.md, App). */
class VehicleCardsTest {
    private val mock = MockWebServer()
    private val secrets = DeviceSecrets(MemorySlots(), FakeCipher())
    private val servers = MemoryServers()
    private val account = Account(servers, secrets, wipeCache = {}, io = Dispatchers.Unconfined)
    private val matches =
        Screen.ScanResult(
            ScannedCode("JH2PC40A0XM000001", Barcode.FORMAT_CODE_39),
            ScanOutcome.Resolved(ScanResolution("vin", listOf(HONDA, OLDER_HONDA))),
        )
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
        secrets.saveSessionToken("session-token-1")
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

        assertEquals(Screen.VehicleCard("v2", VehicleCardState.Loading, matches), state.value.screen)
        gate.complete(Unit)
        settle()
        val card = state.value.screen as Screen.VehicleCard
        assertEquals("v2", (card.card as VehicleCardState.Loaded).vehicle.id)
        assertEquals("/api/v1/vehicles/v2", mock.takeRequest().url.encodedPath)
        assertEquals(matches, card.backTo)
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
        val HONDA = ScanMatch("vehicle", "v1", "Honda CB500X, 2021")
        val OLDER_HONDA = ScanMatch("vehicle", "v2", "Honda CB500X, 2019")

        /** The mechanic's preset: vehicles, but no clients. */
        val MECHANIC = setOf("scan.resolve", "vehicles.read")

        fun signedIn(permissions: Set<String>) = AccountState.SignedIn(SignedInUser("Anna Petrova", permissions))
    }
}
