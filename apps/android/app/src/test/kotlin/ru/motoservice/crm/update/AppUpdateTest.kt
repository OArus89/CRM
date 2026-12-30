package ru.motoservice.crm.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import ru.motoservice.crm.AppVersion
import ru.motoservice.crm.api.generated.Meta

class AppUpdateTest {
    private val installed = 10_400_005L
    private val sha256 = "ab".repeat(32)

    private fun meta(
        minAppVersionCode: Long = 1,
        latestAppVersionCode: Long? = null,
        latestAppVersionName: String? = null,
        latestAppSha256: String? = null,
    ) = Meta(
        serverVersion = "1.4.0-canary.7",
        apiVersion = 1,
        minAppVersionCode = minAppVersionCode,
        latestAppVersionCode = latestAppVersionCode,
        latestAppVersionName = latestAppVersionName,
        latestAppSha256 = latestAppSha256,
    )

    private fun offering(code: Long) = meta(latestAppVersionCode = code, latestAppVersionName = "1.4.0-canary.7", latestAppSha256 = sha256)

    @Test
    fun `offers a newer app, with the version name and SHA-256 to check the download against`() {
        val check = updateCheck(offering(10_400_007), installed)

        assertEquals(AppOffer("1.4.0-canary.7", 10_400_007, sha256), check.offer)
        assertFalse(check.required)
    }

    @Test
    fun `offers nothing that isn't newer, and nothing a server without an app describes`() {
        assertEquals(UpdateCheck.NONE, updateCheck(offering(installed), installed))
        assertEquals(UpdateCheck.NONE, updateCheck(offering(installed - 1), installed))
        assertEquals(UpdateCheck.NONE, updateCheck(meta(), installed))
        // A version code alone leaves nothing to check the download against.
        assertEquals(UpdateCheck.NONE, updateCheck(meta(latestAppVersionCode = 10_400_007), installed))
    }

    @Test
    fun `requires an update below the server's minimum, with or without an app to update to`() {
        val withOffer = updateCheck(offering(10_400_007).copy(minAppVersionCode = 10_400_006), installed)
        val withoutOffer = updateCheck(meta(minAppVersionCode = 10_400_006), installed)

        assertTrue(withOffer.required)
        assertEquals(10_400_007L, withOffer.offer?.versionCode)
        assertTrue(withoutOffer.required)
        assertNull(withoutOffer.offer)
        assertFalse(updateCheck(meta(minAppVersionCode = installed), installed).required)
    }

    @Test
    fun `leaves the development build alone, which can't take a release's signature anyway`() {
        val dev = AppVersion.DEV_VERSION_CODE.toLong()

        assertEquals(UpdateCheck.NONE, updateCheck(offering(10_400_007).copy(minAppVersionCode = 10_400_006), dev))
    }
}
