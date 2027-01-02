package ru.motoservice.crm.vehicles

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import ru.motoservice.crm.account.Account
import ru.motoservice.crm.account.CLIENTS_READ
import ru.motoservice.crm.account.DEVICE_HEADER
import ru.motoservice.crm.account.DeviceSecrets
import ru.motoservice.crm.account.FakeCipher
import ru.motoservice.crm.account.MemoryNotices
import ru.motoservice.crm.account.MemoryServers
import ru.motoservice.crm.account.MemorySlots
import ru.motoservice.crm.account.MockServer
import ru.motoservice.crm.account.SESSION_HEADER
import ru.motoservice.crm.account.UnreachableServer
import ru.motoservice.crm.account.VEHICLES_READ
import ru.motoservice.crm.api.generated.MotoServiceApi
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.server.ServerApi
import java.io.IOException

/** The card a scan opens, answer by answer (docs/modules/vehicles.md, App; VEH-003). */
class VehicleCardTest {
    private val mock = MockWebServer()
    private val server = MockServer(mock)
    private val secrets = DeviceSecrets(MemorySlots(), FakeCipher())
    private val servers = MemoryServers()
    private val account =
        Account(servers, secrets, wipeCache = {}, dropUploads = { 0 }, notices = MemoryNotices(), io = Dispatchers.Unconfined)

    @Before
    fun start() {
        mock.start()
        // Paired and signed in before the app started.
        servers.server = PairedServer(byteArrayOf(1, 2, 3), 8443, listOf("192.168.1.10"))
        secrets.saveCredential(CREDENTIAL)
        secrets.saveSession(TOKEN, "u1")
        runBlocking { account.load() }
    }

    @After
    fun stop() {
        mock.close()
    }

    @Test
    fun `loads the vehicle with its newest readings, and the phone of its client for a user who may see clients`() {
        mock.answer(200, vehicleJson())
        mock.answer(200, clientJson(phone = "\"+7 926 123-45-67\""))

        val card = load(setOf(VEHICLES_READ, CLIENTS_READ)) as VehicleCardState.Loaded

        assertEquals("JH2PC40A0XM000001", card.vehicle.vin)
        assertEquals("1234 AB 77", card.vehicle.registration)
        assertEquals(12_345L, card.vehicle.lastMileage?.value)
        assertEquals(1234L, card.vehicle.lastEngineHours?.value)
        assertEquals("Ivan Petrov", card.vehicle.clientName)
        assertEquals("+7 926 123-45-67", card.phone)
        assertEquals("+7 926 123-45-67", card.dialNumber)
        val vehicleRequest = mock.takeRequest()
        assertEquals("GET", vehicleRequest.method)
        assertEquals("/api/v1/vehicles/v1", vehicleRequest.url.encodedPath)
        assertEquals(CREDENTIAL, vehicleRequest.headers[DEVICE_HEADER])
        assertEquals(TOKEN, vehicleRequest.headers[SESSION_HEADER])
        val clientRequest = mock.takeRequest()
        assertEquals("/api/v1/clients/c1", clientRequest.url.encodedPath)
        assertEquals(TOKEN, clientRequest.headers[SESSION_HEADER])
    }

    @Test
    fun `without clients read, the card has no client to call, and the client isn't asked for`() {
        mock.answer(200, vehicleJson(clientName = null))

        val card = load(setOf(VEHICLES_READ)) as VehicleCardState.Loaded

        assertNull(card.vehicle.clientName)
        assertNull(card.phone)
        assertEquals(1, mock.requestCount)
    }

    @Test
    fun `the session's permissions decide, whatever the server names`() {
        // A vehicle that names its client, to a user whose session holds no clients.read.
        mock.answer(200, vehicleJson())

        val card = load(setOf(VEHICLES_READ))

        // The vehicle only: no GET /api/v1/clients/{clientId}.
        assertEquals(1, mock.requestCount)
        card as VehicleCardState.Loaded
        assertNull(card.phone)
        assertNull(card.dialNumber)
        assertNull(card.vehicle.clientName)
    }

    @Test
    fun `a client without a phone has none to show or call`() {
        listOf("null", "\"\"", "\"  \"").forEach { phone ->
            mock.answer(200, vehicleJson())
            mock.answer(200, clientJson(phone = phone))

            assertNull(phone, (load(setOf(VEHICLES_READ, CLIENTS_READ)) as VehicleCardState.Loaded).phone)
        }
    }

    @Test
    fun `a phone with no number in it shows as typed, with nothing to dial`() {
        mock.answer(200, vehicleJson())
        mock.answer(200, clientJson(phone = "\"$ASK_THE_WIFE\""))

        val card = load(setOf(VEHICLES_READ, CLIENTS_READ)) as VehicleCardState.Loaded

        assertEquals(ASK_THE_WIFE, card.phone)
        assertNull(card.dialNumber)
    }

    @Test
    fun `dials the number a phone starts with`() {
        assertEquals("+7 495 123-45-67", leadingNumber("+7 495 123-45-67 $EXTENSION 12"))
        assertEquals("8 926 111-22-33", leadingNumber("8 926 111-22-33 $OR 8 903 222-33-44"))
        assertEquals("+7 (926) 123-45-67", leadingNumber("  +7 (926) 123-45-67\n"))
        assertEquals("8.926.111.22.33", leadingNumber("8.926.111.22.33"))
        assertNull(leadingNumber(ASK_THE_WIFE))
        // A number after words isn't the number the phone starts with.
        assertNull(leadingNumber("$EXTENSION 12"))
        assertNull(leadingNumber("+"))
        assertEquals(
            "+7 495 123-45-67",
            VehicleCardState.Loaded(fakeVehicle(), "+7 495 123-45-67 $EXTENSION 12").dialNumber,
        )
    }

    @Test
    fun `without vehicles read, the card says so and isn't asked for`() {
        assertEquals(VehicleCardState.Forbidden, load(setOf(CLIENTS_READ)))
        assertEquals(0, mock.requestCount)
    }

    @Test
    fun `before the server has said what the user may do, its answers decide`() {
        mock.answer(200, vehicleJson())
        mock.answer(200, clientJson(phone = "\"+7 926 123-45-67\""))
        mock.answer(403, errorJson("FORBIDDEN"))

        assertEquals("+7 926 123-45-67", (load(null) as VehicleCardState.Loaded).phone)
        assertEquals(VehicleCardState.Forbidden, load(null))
    }

    @Test
    fun `a refusal shows no card, and says why`() {
        mock.answer(403, errorJson("FORBIDDEN"))
        mock.answer(404, errorJson("NOT_FOUND"))
        mock.answer(500, errorJson("INTERNAL"))
        mock.answer(502, "<html>Bad gateway</html>")

        assertEquals(
            listOf(
                VehicleCardState.Forbidden,
                VehicleCardState.Failed("NOT_FOUND"),
                VehicleCardState.Failed("INTERNAL"),
                VehicleCardState.Failed("INTERNAL"),
            ),
            List(4) { load(setOf(VEHICLES_READ)) },
        )
    }

    @Test
    fun `no host answering shows no card`() {
        assertEquals(VehicleCardState.Unreachable, runBlocking { loadVehicleCard(account, UnreachableServer, "v1", setOf(VEHICLES_READ)) })
    }

    @Test
    fun `a client that fails to load fails the card, so that no phone is missing from it unsaid`() {
        mock.answer(200, vehicleJson())
        mock.answer(200, vehicleJson())
        mock.answer(500, errorJson("INTERNAL"))
        val reader = setOf(VEHICLES_READ, CLIENTS_READ)

        assertEquals(VehicleCardState.Unreachable, runBlocking { loadVehicleCard(account, AnsweringOnce(server), "v1", reader) })
        assertEquals(VehicleCardState.Failed("INTERNAL"), load(reader))
    }

    @Test
    fun `a client the server no longer shows the user leaves the card without a phone`() {
        mock.answer(200, vehicleJson())
        mock.answer(403, errorJson("FORBIDDEN"))

        val card = load(setOf(VEHICLES_READ, CLIENTS_READ)) as VehicleCardState.Loaded

        assertEquals("v1", card.vehicle.id)
        assertNull(card.phone)
    }

    @Test
    fun `an archived vehicle still loads, marked archived`() {
        mock.answer(200, vehicleJson(clientName = null, archivedAt = 1_767_225_600_000))

        val card = load(setOf(VEHICLES_READ)) as VehicleCardState.Loaded

        assertEquals(1_767_225_600_000, card.vehicle.archivedAt)
    }

    private fun load(permissions: Set<String>?) = runBlocking { loadVehicleCard(account, server, "v1", permissions) }

    /** [server] for one request; then no host answers. */
    private class AnsweringOnce(
        private val server: ServerApi,
    ) : ServerApi {
        private var answered = false

        override suspend fun <T> call(
            headers: Map<String, String>,
            request: suspend (MotoServiceApi) -> T,
        ): T {
            if (answered) throw IOException("No host answered")
            answered = true
            return server.call(headers, request)
        }
    }

    private companion object {
        const val CREDENTIAL = "device-credential-1"
        const val TOKEN = "session-token-1"

        // Russian as phones are typed in the workshop, escaped: Kotlin files hold no Cyrillic
        // (scripts/check-cyrillic.mjs). "ext.", "or" and "ask the wife".
        const val EXTENSION = "\u0434\u043e\u0431."
        const val OR = "\u0438\u043b\u0438"
        const val ASK_THE_WIFE = "\u0441\u043f\u0440\u043e\u0441\u0438\u0442\u044c \u0443 \u0436\u0435\u043d\u044b"
    }
}
