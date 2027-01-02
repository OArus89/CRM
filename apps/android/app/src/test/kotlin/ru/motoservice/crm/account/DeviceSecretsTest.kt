package ru.motoservice.crm.account

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.security.GeneralSecurityException
import java.security.InvalidKeyException
import java.security.KeyStoreException
import java.security.ProviderException
import java.security.UnrecoverableKeyException
import javax.crypto.IllegalBlockSizeException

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
    fun `a secret moved to another slot fails the tag check there, so it reads as none and goes`() {
        secrets.saveCredential(CREDENTIAL)
        slots.values["session_token"] = slots.values.getValue("device_credential")

        assertNull(secrets.sessionToken)
        assertNull(slots.values["session_token"])
        assertEquals(CREDENTIAL, secrets.credential)
    }

    @Test
    fun `a secret that isn't Base64 reads as none, and goes`() {
        secrets.saveCredential(CREDENTIAL)
        slots.values["session_token"] = "not base64!"

        assertNull(secrets.sessionToken)
        assertEquals(setOf("device_credential"), slots.values.keys)
    }

    @Test
    fun `once the key is gone, every secret reads as none, and goes`() {
        secrets.saveCredential(CREDENTIAL)
        secrets.saveSessionToken(TOKEN)
        cipher.lostKey = true

        assertNull(secrets.credential)
        assertNull(secrets.sessionToken)
        assertEquals(emptyMap<String, String>(), slots.values)
    }

    @Test
    fun `a Keystore that fails for a moment keeps the secret, which opens at the next read`() {
        secrets.saveCredential(CREDENTIAL)
        secrets.saveSessionToken(TOKEN)
        val stored = slots.values.toMap()

        for (failure in PASSING_FAILURES) {
            cipher.failure = { failure }
            cipher.failingOnce += stored.keys

            assertThrows("$failure", GeneralSecurityException::class.java) { secrets.credential }
            assertThrows("$failure", GeneralSecurityException::class.java) { secrets.sessionToken }
            assertEquals("$failure", stored, slots.values)
            assertEquals("$failure", CREDENTIAL, secrets.credential)
            assertEquals("$failure", TOKEN, secrets.sessionToken)
        }
    }

    @Test
    fun `an IllegalArgumentException from the Keystore isn't read as text that isn't Base64, but as a failure that may pass`() {
        secrets.saveCredential(CREDENTIAL)
        val stored = slots.values.toMap()
        // keystore2's answer to an operation used at once from two threads.
        cipher.failure = { IllegalThreadStateException("Cannot update the same operation concurrently.") }
        cipher.failingOnce += "device_credential"

        assertThrows(GeneralSecurityException::class.java) { secrets.credential }
        assertEquals(stored, slots.values)
        assertEquals(CREDENTIAL, secrets.credential)
    }

    @Test
    fun `forgetting the session keeps the credential and the key, and forgetting all keeps neither`() {
        secrets.saveCredential(CREDENTIAL)
        secrets.saveSessionToken(TOKEN)

        secrets.forgetSession()
        assertNull(secrets.sessionToken)
        assertEquals(CREDENTIAL, secrets.credential)
        assertEquals(0, cipher.keyDeletions)

        secrets.forgetAll()
        assertNull(secrets.credential)
        assertEquals(emptyMap<String, String>(), slots.values)
        assertEquals(1, cipher.keyDeletions)
    }

    @Test
    fun `a key the Keystore fails to delete, a runtime error too, still leaves no slot behind`() {
        val failures =
            listOf(KeyStoreException("Failed to delete entry"), ProviderException("Keystore operation failed"), DAEMON_RESTARTING)
        for (failure in failures) {
            secrets.saveCredential(CREDENTIAL)
            secrets.saveSessionToken(TOKEN)
            cipher.deleteFailure = { failure }

            secrets.forgetAll()

            assertEquals("$failure", emptyMap<String, String>(), slots.values)
        }
    }

    @Test
    fun `a Keystore that refuses to seal, with a runtime error too, is a security failure, and keeps nothing`() {
        for (failure in listOf(ProviderException("The Keystore is busy"), DAEMON_RESTARTING)) {
            cipher.sealFailure = { failure }

            assertThrows("$failure", GeneralSecurityException::class.java) { secrets.saveCredential(CREDENTIAL) }
            assertThrows("$failure", GeneralSecurityException::class.java) { secrets.saveSessionToken(TOKEN) }
            assertEquals("$failure", emptyMap<String, String>(), slots.values)
        }
    }

    private companion object {
        const val CREDENTIAL = "device-credential-1"
        const val TOKEN = "session-token-1"

        /** What Android's Keystore throws while its daemon restarts and the daemon's binder is null. */
        val DAEMON_RESTARTING =
            NullPointerException(
                "Attempt to invoke interface method 'android.os.IBinder android.os.IInterface.asBinder()' on a null object reference",
            )

        /** How the Android Keystore reports failures of its own, which may pass. */
        val PASSING_FAILURES =
            listOf(
                ProviderException("Keystore operation failed"),
                KeyStoreException("System error"),
                UnrecoverableKeyException("Failed to obtain information about key"),
                InvalidKeyException("Keystore operation failed"),
                IllegalBlockSizeException(),
                DAEMON_RESTARTING,
            )
    }
}
