package ru.motoservice.buildlogic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LicencesTest {
    @Test
    fun anAddressNamesItsLicenceWhateverItsForm() {
        for (url in listOf(
            "http://www.apache.org/licenses/LICENSE-2.0.txt",
            "https://www.apache.org/licenses/LICENSE-2.0",
            "https://apache.org/licenses/LICENSE-2.0.html",
            "https://opensource.org/licenses/Apache-2.0/",
        )) {
            assertEquals(url, Licence.APACHE_2_0, identify(DeclaredLicence(null, url)))
        }
        assertEquals(Licence.ML_KIT, identify(DeclaredLicence(null, "https://developers.google.com/ml-kit/terms")))
    }

    @Test
    fun theNameCountsWhenTheAddressIsMissingOrUnknown() {
        assertEquals(Licence.MIT, identify(DeclaredLicence("The MIT License", null)))
        assertEquals(Licence.BSD_3_CLAUSE, identify(DeclaredLicence(" BSD-3-Clause ", "https://example.com/LICENSE")))
    }

    @Test
    fun aKnownAddressOutweighsTheName() {
        assertEquals(Licence.APACHE_2_0, identify(DeclaredLicence("MIT", "https://www.apache.org/licenses/LICENSE-2.0")))
    }

    @Test
    fun anUnknownLicenceIsNoneOfThem() {
        assertNull(identify(DeclaredLicence("GNU General Public License, version 2", "https://www.gnu.org/licenses/gpl-2.0.html")))
        assertNull(identify(DeclaredLicence(null, null)))
    }

    @Test
    fun aCopyOfATextIsToldFromAMentionOfIt() {
        val mit = "Copyright 2020 Someone\n\nPermission is hereby granted, free of charge,\nto any person obtaining a copy of this software"
        assertTrue(isTextOf(Licence.MIT, mit))
        assertFalse(isTextOf(Licence.MIT, "Licensed under the MIT License."))
        val bsd = "Redistribution and use in source and binary\n forms ... * Neither the name of Google nor"
        assertTrue(isTextOf(Licence.BSD_3_CLAUSE, bsd))
        assertFalse(isTextOf(Licence.BSD_3_CLAUSE, "Redistribution and use in source and binary forms, with two clauses only"))
        assertFalse(isTextOf(Licence.APACHE_2_0, "Apache License Version 2.0"))
    }
}
