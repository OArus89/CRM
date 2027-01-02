package ru.motoservice.crm.ui

import org.junit.Assert.assertEquals
import org.junit.Test

/** Numbers and dates as Russian writes them, whatever the phone's language. */
class RussianFormatTest {
    @Test
    fun `parts thousands with a no-break space, as the web does`() {
        assertEquals(
            listOf("0", "999", "1\u00A0234", "12\u00A0345", "1\u00A0234\u00A0567", "100\u00A0000\u00A0000", "-12\u00A0345"),
            listOf(0L, 999L, 1234L, 12_345L, 1_234_567L, 100_000_000L, -12_345L).map(::russianNumber),
        )
    }

    @Test
    fun `writes tenths with one decimal after a comma`() {
        assertEquals(
            listOf("123,4", "50,0", "0,5", "0,0", "1\u00A0234\u00A0567,8", "-0,5"),
            listOf(1234L, 500L, 5L, 0L, 12_345_678L, -5L).map(::russianTenths),
        )
    }

    @Test
    fun `writes a date day first, and leaves anything but a date as it came`() {
        assertEquals("01.12.2026", russianDate("2026-12-01"))
        assertEquals(listOf("2026-12-01T10:00", "1.12.2026", ""), listOf("2026-12-01T10:00", "1.12.2026", "").map(::russianDate))
    }

    @Test
    fun `counts for plurals keep their last two digits beyond an Int`() {
        assertEquals(listOf(0, 5, 21, Int.MAX_VALUE), listOf(0L, 5L, 21L, Int.MAX_VALUE.toLong()).map(::pluralQuantity))
        // 3 000 000 021 ends as 21 does, and -1 as 1: both take the form of one.
        assertEquals(listOf(21, 1, 12), listOf(3_000_000_021L, -1L, -112L).map(::pluralQuantity))
    }
}
