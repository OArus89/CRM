package ru.motoservice.crm.scan

import com.google.mlkit.vision.barcode.common.Barcode

/**
 * Decides when a read can be trusted (architecture §14). Most formats detect their own errors: QR,
 * Data Matrix, Aztec and PDF417 correct them, and EAN, UPC, Code 128 and Code 93 carry check
 * characters. Code 39, Codabar and ITF carry none, so a blurred frame can turn one code into another
 * valid one: CI saw a VIN label read with two characters wrong. Like a hand-held scanner's redundancy
 * setting, a code of those formats counts only once the same text comes back [reads] times in a row.
 */
class ReadConfirmation(
    private val reads: Int = 2,
) {
    private var candidate: ScannedCode? = null
    private var seen = 0

    /** [code] once it can be trusted, otherwise null. */
    fun offer(code: ScannedCode): ScannedCode? {
        if (code.format !in UNCHECKED) return code
        seen = if (code == candidate) seen + 1 else 1
        candidate = code
        return code.takeIf { seen >= reads }
    }

    private companion object {
        val UNCHECKED = setOf(Barcode.FORMAT_CODE_39, Barcode.FORMAT_CODABAR, Barcode.FORMAT_ITF)
    }
}
