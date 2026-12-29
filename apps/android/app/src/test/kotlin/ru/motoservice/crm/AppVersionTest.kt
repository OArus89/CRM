package ru.motoservice.crm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AppVersionTest {
    @Test
    fun stableAndCanaryCodes() {
        assertEquals(10_400_999, AppVersion.versionCodeOf("1.4.0"))
        assertEquals(10_400_007, AppVersion.versionCodeOf("1.4.0-canary.7"))
        assertEquals(AppVersion.DEV_VERSION_CODE, AppVersion.versionCodeOf("0.0.0-dev"))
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

    @Test(expected = IllegalArgumentException::class)
    fun rejectsMinorAbove99() {
        AppVersion.versionCodeOf("1.100.0")
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsCanaryZero() {
        AppVersion.versionCodeOf("1.4.0-canary.0")
    }
}
