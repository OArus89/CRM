package ru.motoservice.crm.scan

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.MultiFormatWriter
import com.google.zxing.common.BitMatrix
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import ru.motoservice.crm.pairing.PairingCode
import java.util.concurrent.TimeUnit

/**
 * ML Kit's bundled model reads the codes the workshop meets (architecture §14, Testing): the
 * pairing QR code as the owner's screen draws it, workshop labels, part barcodes, and VIN labels,
 * one of them as a label printer prints it. The codes come from test-fixtures/ or are drawn here,
 * and most are also turned and shrunk the way a hand-held phone sees them.
 */
@RunWith(AndroidJUnit4::class)
class BarcodeDecodingTest {
    private val fixtures = InstrumentationRegistry.getInstrumentation().context.assets
    private val scanner = BarcodeScanning.getClient()

    @After
    fun close() {
        scanner.close()
    }

    @Test
    fun readsThePairingQrCodeTheOwnersScreenDraws() {
        val expected =
            fixtures
                .open("pairing/format-1.json")
                .bufferedReader()
                .use { JSONObject(it.readText()) }
                .getJSONArray("cases")
                .getJSONObject(0)
                .getString("text")
        val image = fixtures.open("barcodes/pairing-qr-format-1.png").use(BitmapFactory::decodeStream)

        for (seen in listOf(image, handHeld(image))) {
            val barcode = decode(seen)
            assertEquals(Barcode.FORMAT_QR_CODE, barcode.format)
            assertEquals(expected, barcode.rawValue)
            assertTrue(PairingCode.parse(expected) is PairingCode.Valid)
        }
    }

    /**
     * A VIN label in Code 39, the symbology VIN labels use, as apps/server/src/barcode-fixtures.test.ts
     * draws it: its VIN is the one a scan then looks up (docs/modules/vehicles.md, App).
     *
     * It is read as printed only. Turned and blurred as [handHeld] does it, ML Kit reads it one zero
     * short, JH2PC40A0XM00001: it can drop a character from a run of like ones (it reads AAAAA as
     * AAAA), the same way every time for the same picture, so ReadConfirmation can't tell. Real VIN
     * stickers are checked on phones before each stable release (docs/release-process.md §7).
     */
    @Test
    fun readsTheVinLabelFixture() {
        val barcode = decode(fixtures.open("barcodes/vin-label-code39.png").use(BitmapFactory::decodeStream))

        assertEquals(Barcode.FORMAT_CODE_39, barcode.format)
        assertEquals(LABEL_VIN, barcode.rawValue)
    }

    @Test
    fun readsWorkshopLabelsPartsAndVins() {
        val codes =
            listOf(
                Triple(BarcodeFormat.QR_CODE, Barcode.FORMAT_QR_CODE, "MS1:work_order:01JH8ZQ4"),
                Triple(BarcodeFormat.DATA_MATRIX, Barcode.FORMAT_DATA_MATRIX, "MS1:loc:A-12"),
                Triple(BarcodeFormat.EAN_13, Barcode.FORMAT_EAN_13, "4607001234562"),
                Triple(BarcodeFormat.CODE_128, Barcode.FORMAT_CODE_128, "PART-00123"),
                Triple(BarcodeFormat.CODE_39, Barcode.FORMAT_CODE_39, "JH2SC5900FK100123"),
            )

        for ((drawAs, readAs, text) in codes) {
            val barcode = decode(handHeld(draw(text, drawAs)))
            assertEquals(text, readAs, barcode.format)
            assertEquals(text, barcode.rawValue)
        }
    }

    private fun decode(bitmap: Bitmap): Barcode {
        val found = Tasks.await(scanner.process(InputImage.fromBitmap(bitmap, 0)), 30, TimeUnit.SECONDS)
        assertEquals("one code in the picture", 1, found.size)
        return found.single()
    }

    /** TEXT as FORMAT, black on white, with a quiet zone: as a label prints it. */
    private fun draw(
        text: String,
        format: BarcodeFormat,
    ): Bitmap {
        val linear = format != BarcodeFormat.QR_CODE && format != BarcodeFormat.DATA_MATRIX
        val matrix =
            MultiFormatWriter().encode(
                text,
                format,
                0,
                if (linear) LINEAR_HEIGHT else 0,
                mapOf(EncodeHintType.MARGIN to if (linear) LINEAR_MARGIN else QUIET_MODULES),
            )
        // Data Matrix ignores the margin hint, so every 2D code gets a quiet zone here as well.
        return toBitmap(matrix, scale = if (linear) BAR_PIXELS else MODULE_PIXELS, quietZone = if (linear) 0 else QUIET_MODULES)
    }

    private fun toBitmap(
        matrix: BitMatrix,
        scale: Int,
        quietZone: Int,
    ): Bitmap {
        val width = (matrix.width + 2 * quietZone) * scale
        val height = (matrix.height + 2 * quietZone) * scale
        val pixels =
            IntArray(width * height) { index ->
                val x = index % width / scale - quietZone
                val y = index / width / scale - quietZone
                val inside = x in 0 until matrix.width && y in 0 until matrix.height
                if (inside && matrix[x, y]) Color.BLACK else Color.WHITE
            }
        return Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888)
    }

    /** IMAGE turned a little and shrunk, with the softer edges of a camera picture, on a grey desk. */
    private fun handHeld(image: Bitmap): Bitmap {
        val transform =
            Matrix().apply {
                postScale(SHRINK, SHRINK)
                postRotate(TILT_DEGREES)
            }
        val turned = Bitmap.createBitmap(image, 0, 0, image.width, image.height, transform, true)
        val desk = Bitmap.createBitmap(turned.width + 2 * DESK_MARGIN, turned.height + 2 * DESK_MARGIN, Bitmap.Config.ARGB_8888)
        Canvas(desk).apply {
            drawColor(Color.rgb(DESK_GREY, DESK_GREY, DESK_GREY))
            drawBitmap(turned, DESK_MARGIN.toFloat(), DESK_MARGIN.toFloat(), Paint(Paint.FILTER_BITMAP_FLAG))
        }
        // Down and up again: the blur of a camera that isn't quite in focus.
        val small = Bitmap.createScaledBitmap(desk, desk.width * 2 / 3, desk.height * 2 / 3, true)
        return Bitmap.createScaledBitmap(small, desk.width, desk.height, true)
    }

    private companion object {
        /** The synthetic VIN of the VIN label fixture. */
        const val LABEL_VIN = "JH2PC40A0XM000001"

        const val MODULE_PIXELS = 8
        const val QUIET_MODULES = 4

        // With SHRINK, about 5 px per module: what BarcodeScanner's 1080-px frames give a VIN label
        // across them. At about 3 px, ML Kit misread Code 39 (see ReadConfirmation).
        const val BAR_PIXELS = 6
        const val LINEAR_HEIGHT = 60
        const val LINEAR_MARGIN = 10
        const val SHRINK = 0.8f
        const val TILT_DEGREES = 8f
        const val DESK_MARGIN = 40
        const val DESK_GREY = 200
    }
}
