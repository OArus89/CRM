package ru.motoservice.crm.account

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.security.GeneralSecurityException

class DeviceSecretsTest {
    private val slots = MemorySlots()
    private val cipher = FakeCipher()
    private val secrets = DeviceSecrets(slots, cipher)

    @Test
    fun `keeps the credential and the session token sealed, never as they came`() {
        secrets.saveCredential(CREDENTIAL)
        secrets.saveSessionToken(TOKEN)

        assertEquals(CREDENTIAL, secrets.credential)
        assertEquals(TOKEN, secrets.sessionToken)
        assertEquals(2, slots.values.size)
        slots.values.values.forEach { stored ->
            assertFalse(stored, stored.contains(CREDENTIAL) || stored.contains(TOKEN))
        }
    }

    @Test
    fun `a secret moved to another slot doesn't open there, and goes`() {
        secrets.saveCredential(CREDENTIAL)
        slots.values["session_token"] = slots.values.getValue("device_credential")

        assertNull(secrets.sessionToken)
        assertNull(slots.values["session_token"])
        assertEquals(CREDENTIAL, secrets.credential)
    }

    @Test
    fun `a secret that won't open, or isn't Base64, reads as none and goes`() {
        secrets.saveCredential(CREDENTIAL)
        slots.values["session_token"] = "not base64!"

        assertNull(secrets.sessionToken)
        cipher.lostKey = true
        assertNull(secrets.credential)
        assertEquals(emptyMap<String, String>(), slots.values)
    }

    @Test
    fun `forgetting the session keeps the credential, and forgetting all keeps nothing`() {
        secrets.saveCredential(CREDENTIAL)
        secrets.saveSessionToken(TOKEN)

        secrets.forgetSession()
        assertNull(secrets.sessionToken)
        assertEquals(CREDENTIAL, secrets.credential)

        secrets.forgetAll()
        assertNull(secrets.credential)
        assertEquals(emptyMap<String, String>(), slots.values)
    }

    @Test
    fun `a Keystore that refuses to seal is a security failure, and keeps nothing`() {
        cipher.refusing = true

        assertThrows(GeneralSecurityException::class.java) { secrets.saveCredential(CREDENTIAL) }
        assertEquals(emptyMap<String, String>(), slots.values)
    }

    private companion object {
        const val CREDENTIAL = "device-credential-1"
        const val TOKEN = "session-token-1"
    }
}
