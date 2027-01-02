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
    fun `keeps the credential, the session token and whose it is sealed, never as they came`() {
        secrets.saveCredential(CREDENTIAL)
        secrets.saveSession(TOKEN, USER)

        assertEquals(CREDENTIAL, secrets.credential)
        assertEquals(TOKEN, secrets.sessionToken)
        assertEquals(USER, secrets.sessionUser)
        assertEquals(3, slots.values.size)
        slots.values.values.forEach { stored ->
            assertFalse(stored, stored.contains(CREDENTIAL) || stored.contains(TOKEN) || stored.contains(USER))
        }
    }

    @Test
    fun `a session the phone can't keep whole keeps no token without its user`() {
        secrets.saveCredential(CREDENTIAL)
        // The user's slot is written first: the token's write fails.
        cipher.onSeal = { slot -> if (slot == "session_token") cipher.sealFailure = { ProviderException("The Keystore is busy") } }

        assertThrows(GeneralSecurityException::class.java) { secrets.saveSession(TOKEN, USER) }

        assertNull(secrets.sessionToken)
        assertEquals(USER, secrets.sessionUser)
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
        secrets.saveSession(TOKEN, USER)
        cipher.lostKey = true

        assertNull(secrets.credential)
        assertNull(secrets.sessionToken)
        assertNull(secrets.sessionUser)
        assertEquals(emptyMap<String, String>(), slots.values)
    }

    @Test
    fun `a Keystore that fails for a moment keeps the secret, which opens at the next read`() {
        secrets.saveCredential(CREDENTIAL)
        secrets.saveSession(TOKEN, USER)
        val stored = slots.values.toMap()

        for (failure in PASSING_FAILURES) {
            cipher.failure = { failure }
            cipher.failingOnce += stored.keys

            assertThrows("$failure", GeneralSecurityException::class.java) { secrets.credential }
            assertThrows("$failure", GeneralSecurityException::class.java) { secrets.sessionToken }
            assertThrows("$failure", GeneralSecurityException::class.java) { secrets.sessionUser }
            assertEquals("$failure", stored, slots.values)
            assertEquals("$failure", CREDENTIAL, secrets.credential)
            assertEquals("$failure", TOKEN, secrets.sessionToken)
            assertEquals("$failure", USER, secrets.sessionUser)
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
        secrets.saveSession(TOKEN, USER)

        secrets.forgetSession()
        assertNull(secrets.sessionToken)
        assertNull(secrets.sessionUser)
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
            secrets.saveSession(TOKEN, USER)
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
            assertThrows("$failure", GeneralSecurityException::class.java) { secrets.saveSession(TOKEN, USER) }
            assertEquals("$failure", emptyMap<String, String>(), slots.values)
        }
    }

    private companion object {
        const val CREDENTIAL = "device-credential-1"
        const val TOKEN = "session-token-1"

        // A dash, which no Base64 holds: it never shows in what is stored by chance.
        const val USER = "user-1"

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
