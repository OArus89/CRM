package ru.motoservice.crm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AppVersionTest {
    @Test
    fun stableAndCanaryCodes() {
        assertEquals(10_400_999, AppVersion.versionCodeOf("1.4.0"))
        assertEquals(10_400_007, AppVersion.versionCodeOf("1.4.0-canary.7"))
        assertEquals(AppVersion.DEV_VERSION_CODE, AppVersion.versionCodeOf(AppVersion.DEV_VERSION_NAME))
    }

    @Test
    fun stableSortsAfterItsCanariesAndBeforeTheNextVersion() {
        assertTrue(AppVersion.versionCodeOf("1.4.0") > AppVersion.versionCodeOf("1.4.0-canary.998"))
        assertTrue(AppVersion.versionCodeOf("1.4.1-canary.1") > AppVersion.versionCodeOf("1.4.0"))
        assertTrue(AppVersion.versionCodeOf("2.0.0-canary.1") > AppVersion.versionCodeOf("1.99.99"))
    }

    @Test
    fun theBuildUsesTheSameFormula() {
        assertEquals(AppVersion.versionCodeOf(BuildConfig.VERSION_NAME), BuildConfig.VERSION_CODE)
    }

    @Test
    fun rejectsOutOfRangeParts() {
        for (name in listOf("210.0.0", "1.100.0", "1.4.100", "1.4.0-canary.0", "1.4.0-canary.999")) {
            assertThrows(name, IllegalArgumentException::class.java) { AppVersion.versionCodeOf(name) }
        }
    }

    @Test
    fun rejectsNamesThatAreNotReleaseVersions() {
        for (name in listOf("v1.4.0", "1.4.0-rc.1", "1.4.0\n", "1.4", "", "0.0.0-dev2")) {
            assertThrows(name, IllegalArgumentException::class.java) { AppVersion.versionCodeOf(name) }
        }
    }
}
