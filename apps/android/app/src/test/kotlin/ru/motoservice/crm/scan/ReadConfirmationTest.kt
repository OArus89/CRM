package ru.motoservice.crm.scan

import com.google.mlkit.vision.barcode.common.Barcode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReadConfirmationTest {
    private val vin = ScannedCode("JH2SC5900FK100123", Barcode.FORMAT_CODE_39)

    @Test
    fun `trusts a format that detects its own errors at once`() {
        val label = ScannedCode("MS1:work_order:7", Barcode.FORMAT_QR_CODE)

        assertEquals(label, ReadConfirmation().offer(label))
    }

    @Test
    fun `waits for a code without check characters to come back the same`() {
        val confirmation = ReadConfirmation()

        assertNull(confirmation.offer(vin))
        assertEquals(vin, confirmation.offer(vin))
    }

    @Test
    fun `starts again when a read differs`() {
        // What CI saw on a blurred VIN label: two characters wrong.
        val misread = ScannedCode("6H2SC59000K100123", Barcode.FORMAT_CODE_39)
        val confirmation = ReadConfirmation()

        assertNull(confirmation.offer(misread))
        assertNull(confirmation.offer(vin))
        assertEquals(vin, confirmation.offer(vin))
    }
}
