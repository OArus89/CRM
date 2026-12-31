package ru.motoservice.crm.account

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.util.UUID

/** The Android Keystore seals the phone's secrets: each opens for its slot only, and only while the key is there. */
@RunWith(AndroidJUnit4::class)
class KeystoreCipherTest {
    private val alias = "test_${UUID.randomUUID()}"
    private val cipher = KeystoreCipher(alias)

    @After
    fun deleteKey() {
        KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(alias)
    }

    @Test
    fun opensWhatItSealedForTheSameSlot() {
        val sealed = cipher.seal(SECRET, CREDENTIAL_SLOT)

        assertArrayEquals(SECRET, cipher.open(sealed, CREDENTIAL_SLOT))
        // Each seal has an IV of its own, so the same secret never seals the same way twice.
        assertFalse(sealed.contentEquals(cipher.seal(SECRET, CREDENTIAL_SLOT)))
    }

    @Test
    fun refusesAnotherSlotAChangedByteOrTooFewBytes() {
        val sealed = cipher.seal(SECRET, CREDENTIAL_SLOT)
        val changed = sealed.copyOf().also { it[it.lastIndex] = (it[it.lastIndex].toInt() xor 1).toByte() }

        assertThrows(GeneralSecurityException::class.java) { cipher.open(sealed, "session_token") }
        assertThrows(GeneralSecurityException::class.java) { cipher.open(changed, CREDENTIAL_SLOT) }
        assertThrows(GeneralSecurityException::class.java) { cipher.open(sealed.copyOf(IV_BYTES), CREDENTIAL_SLOT) }
    }

    @Test
    fun refusesWhatItSealedOnceTheKeyIsGone() {
        val sealed = cipher.seal(SECRET, CREDENTIAL_SLOT)
        deleteKey()

        assertThrows(GeneralSecurityException::class.java) { cipher.open(sealed, CREDENTIAL_SLOT) }
        // Sealing makes a new key, which opens what it seals and nothing the old one sealed.
        assertArrayEquals(SECRET, cipher.open(cipher.seal(SECRET, CREDENTIAL_SLOT), CREDENTIAL_SLOT))
        assertThrows(GeneralSecurityException::class.java) { cipher.open(sealed, CREDENTIAL_SLOT) }
    }

    private companion object {
        val SECRET = "device-credential-1".toByteArray()
        const val CREDENTIAL_SLOT = "device_credential"
        const val IV_BYTES = 12
    }
}
