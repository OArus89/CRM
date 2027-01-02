package ru.motoservice.crm.scan

import com.google.mlkit.vision.barcode.common.Barcode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import ru.motoservice.crm.R
import ru.motoservice.crm.api.generated.ScanMatch
import ru.motoservice.crm.api.generated.ScanResolution

/** What the app makes of a scan's answer (docs/modules/vehicles.md, App; VEH-003). */
class ScanMatchesTest {
    @Test
    fun `a vehicle that is the only match opens at once`() {
        assertEquals(HONDA, vehicleToOpen(ScanResolution("vin", listOf(HONDA))))
        assertEquals(HONDA, vehicleToOpen(ScanResolution("workshop_label", listOf(HONDA))))
    }

    @Test
    fun `several vehicles, a record of another kind, or none open nothing at once`() {
        assertNull(vehicleToOpen(ScanResolution("vin", listOf(HONDA, HONDA.copy(id = "v2", title = "Honda CB500X, 2019")))))
        assertNull(vehicleToOpen(ScanResolution("workshop_label", listOf(ScanMatch("work_order", "w1", "WO-0001")))))
        assertNull(vehicleToOpen(ScanResolution("vin", emptyList())))
    }

    @Test
    fun `a VIN or a vehicle's label that matched nothing is a vehicle not found`() {
        assertEquals(R.string.result_vehicle_not_found, noMatchText(code(VIN), "vin", READER))
        assertEquals(R.string.result_vehicle_not_found, noMatchText(code("MS1:vehicle:01JH8ZQ4"), "workshop_label", READER))
        // A label is read whatever its case, as the server reads it.
        assertEquals(R.string.result_vehicle_not_found, noMatchText(code(" ms1:VEHICLE:01jh8zq4\n"), "workshop_label", READER))
        // Before the server has said what the user may do.
        assertEquals(R.string.result_vehicle_not_found, noMatchText(code(VIN), "vin", null))
    }

    @Test
    fun `without vehicles read, a VIN that matched nothing says the user may not see vehicles`() {
        assertEquals(R.string.vehicle_forbidden, noMatchText(code(VIN), "vin", setOf("scan.resolve")))
        assertEquals(R.string.vehicle_forbidden, noMatchText(code("MS1:vehicle:01JH8ZQ4"), "workshop_label", setOf("scan.resolve")))
    }

    @Test
    fun `any other code that matched nothing matched no record, as before`() {
        listOf(
            "MS1:work_order:01JH8ZQ4" to "workshop_label",
            "4607001234562" to "barcode",
            // A frame number: the server looks it up as a VIN, though it is none by its look.
            "VTR250-1000123" to "barcode",
            // The server tells the kind: a kind the app doesn't know is no VIN to it.
            VIN to "a_newer_kind",
            // A label of a vehicle the server didn't read as a label.
            "MS1:vehicle:01JH8ZQ4" to "barcode",
        ).forEach { (text, kind) ->
            assertEquals(text, R.string.result_none, noMatchText(code(text), kind, READER))
            assertEquals(text, R.string.result_none, noMatchText(code(text), kind, setOf("scan.resolve")))
        }
    }

    @Test
    fun `reads the type of a workshop label as the server does, and of nothing else`() {
        assertEquals("vehicle", workshopLabelType("MS1:vehicle:01JH8ZQ4"))
        assertEquals("vehicle", workshopLabelType(" Ms1:Vehicle:a-1_b\n"))
        assertEquals("work_order", workshopLabelType("MS1:work_order:7"))
        listOf("MS1:vehicle:", "MS1::7", "MS1:1st:7", "MS1:vehicle:7:8", "MS2:vehicle:7", "MS1:vehicle:7 8", VIN).forEach {
            assertNull(it, workshopLabelType(it))
        }
    }

    private fun code(text: String) = ScannedCode(text, Barcode.FORMAT_CODE_39)

    private companion object {
        const val VIN = "JH2PC40A0XM000001"
        val HONDA = ScanMatch("vehicle", "v1", "Honda CB500X, 2021")
        val READER = setOf("scan.resolve", "vehicles.read")
    }
}
