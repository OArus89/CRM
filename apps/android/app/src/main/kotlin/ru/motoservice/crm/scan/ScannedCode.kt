package ru.motoservice.crm.scan

import androidx.annotation.StringRes
import com.google.mlkit.vision.barcode.common.Barcode
import ru.motoservice.crm.R

/** A code the camera read: its text, and its format as ML Kit names it ([Barcode.FORMAT_QR_CODE]…). */
data class ScannedCode(
    val text: String,
    val format: Int,
)

private val formatNames =
    mapOf(
        Barcode.FORMAT_QR_CODE to R.string.format_qr,
        Barcode.FORMAT_DATA_MATRIX to R.string.format_data_matrix,
        Barcode.FORMAT_EAN_13 to R.string.format_ean_13,
        Barcode.FORMAT_EAN_8 to R.string.format_ean_8,
        Barcode.FORMAT_UPC_A to R.string.format_upc_a,
        Barcode.FORMAT_UPC_E to R.string.format_upc_e,
        Barcode.FORMAT_CODE_128 to R.string.format_code_128,
        Barcode.FORMAT_CODE_39 to R.string.format_code_39,
        Barcode.FORMAT_CODE_93 to R.string.format_code_93,
        Barcode.FORMAT_CODABAR to R.string.format_codabar,
        Barcode.FORMAT_ITF to R.string.format_itf,
        Barcode.FORMAT_PDF417 to R.string.format_pdf417,
        Barcode.FORMAT_AZTEC to R.string.format_aztec,
    )

/** The format's name, as labels print it. */
@StringRes
fun formatName(format: Int): Int = formatNames[format] ?: R.string.format_unknown
