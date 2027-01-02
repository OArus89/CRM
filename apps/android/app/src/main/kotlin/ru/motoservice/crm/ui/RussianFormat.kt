package ru.motoservice.crm.ui

import kotlin.math.absoluteValue

/*
 * Numbers and dates as Russian writes them, whatever the phone's language (architecture §13: the
 * app's text is Russian only), and as the web's formatters write them (packages/i18n, Intl with
 * ru-RU). Nothing here reads the phone's locale.
 */

/** What parts thousands: a no-break space, so a number never breaks across lines. */
private const val THOUSANDS = '\u00A0'
private const val GROUP = 3
private const val TEN = 10L
private val ISO_DATE = Regex("""(\d{4})-(\d{2})-(\d{2})""")

/** [value] with its thousands apart: «12 345». */
fun russianNumber(value: Long): String {
    val digits = value.toString().removePrefix("-")
    val grouped =
        digits
            .reversed()
            .chunked(GROUP)
            .joinToString(THOUSANDS.toString())
            .reversed()
    return if (value < 0) "-$grouped" else grouped
}

/** A value held in tenths, such as engine hours, with its one decimal after a comma: «123,4» for 1234. */
fun russianTenths(tenths: Long): String {
    val sign = if (tenths < 0) "-" else ""
    val magnitude = tenths.absoluteValue
    return "$sign${russianNumber(magnitude / TEN)},${magnitude % TEN}"
}

/** A date without a time, as the API gives it (YYYY-MM-DD): «01.12.2026». Anything else stays as it came. */
fun russianDate(isoDate: String): String =
    ISO_DATE.matchEntire(isoDate)?.destructured?.let { (year, month, day) -> "$day.$month.$year" } ?: isoDate
