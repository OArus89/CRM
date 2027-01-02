package ru.motoservice.crm.vehicles

import kotlinx.serialization.json.Json
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import ru.motoservice.crm.api.generated.Vehicle

/**
 * A vehicle as GET /api/v1/vehicles/{vehicleId} answers: synthetic, with the VIN
 * docs/modules/vehicles.md scans, 12 345 km and 123,4 engine hours read on 2026-12-01.
 */
fun vehicleJson(
    id: String = "v1",
    clientName: String? = "Ivan Petrov",
    archivedAt: Long? = null,
) = """{"id":"$id","clientId":"c1","clientName":${clientName?.let { "\"$it\"" }},"category":"motorcycle",""" +
    """"make":"Honda","model":"CB500X","year":2021,"vin":"JH2PC40A0XM000001","registration":"1234 AB 77",""" +
    """"engineCc":471,"color":null,"mileageUnit":"km","notes":null,""" +
    """"lastMileage":{"id":"r1","type":"mileage","value":12345,"unit":"km","takenOn":"2026-12-01","reason":null,""" +
    """"authorId":"u1","authorName":"Anna Petrova","createdAt":1},""" +
    """"lastEngineHours":{"id":"r2","type":"engine_hours","value":1234,"unit":"h","takenOn":"2026-12-01","reason":null,""" +
    """"authorId":"u1","authorName":"Anna Petrova","createdAt":2},""" +
    """"hasMileageReadings":true,"archivedAt":$archivedAt,"version":3,"createdAt":1,"updatedAt":2}"""

/** The vehicle of [vehicleJson], as the app reads it. */
fun fakeVehicle(
    id: String = "v1",
    clientName: String? = "Ivan Petrov",
): Vehicle = Json.decodeFromString(Vehicle.serializer(), vehicleJson(id, clientName))

/** A client as GET /api/v1/clients/{clientId} answers, with [phone] as JSON: synthetic. */
fun clientJson(phone: String) =
    """{"id":"c1","type":"individual","name":"Ivan Petrov","phone":$phone,"contacts":null,"email":null,""" +
        """"address":null,"notes":null,"vehicleCount":1,"archivedAt":null,"version":1,"createdAt":1,"updatedAt":1}"""

/** The server's refusal with [code]. */
fun errorJson(code: String) = """{"error":{"code":"$code","message":"Refused"}}"""

/** Queues the answer [code] with [body], as JSON. */
fun MockWebServer.answer(
    code: Int,
    body: String,
) = enqueue(
    MockResponse
        .Builder()
        .code(code)
        .addHeader("Content-Type", "application/json")
        .body(body)
        .build(),
)
