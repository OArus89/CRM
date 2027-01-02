package ru.motoservice.crm.account

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Seals the phone's secrets, its device credential and session token, so that what is stored is
 * useless without a key that never leaves the phone (architecture §7.4; CLAUDE.md, Android app).
 */
interface SecretCipher {
    /**
     * [plain], sealed for [slot]: it opens for that slot only, so one secret can't stand in for another.
     *
     * @throws GeneralSecurityException or a RuntimeException, such as [java.security.ProviderException],
     *   when the Keystore fails.
     */
    fun seal(
        plain: ByteArray,
        slot: String,
    ): ByteArray

    /**
     * What [seal] sealed for [slot].
     *
     * @throws AEADBadTagException when [sealed] isn't that: changed, cut short, or sealed for another
     *   slot or with another key.
     * @throws LostKeyException when the key is gone, so nothing it sealed opens again.
     * @throws GeneralSecurityException or a RuntimeException, such as [java.security.ProviderException],
     *   when the Keystore fails otherwise, which may pass.
     */
    fun open(
        sealed: ByteArray,
        slot: String,
    ): ByteArray

    /**
     * Deletes the key, so the next [seal] makes a new one and nothing sealed before opens again.
     *
     * @throws GeneralSecurityException or a RuntimeException, such as [java.security.ProviderException],
     *   when the Keystore can't.
     */
    fun deleteKey()
}

/** The key that sealed the phone's secrets is gone, so nothing it sealed opens again. */
class LostKeyException(
    message: String,
) : GeneralSecurityException(message)

/**
 * AES-256-GCM with a key in the Android Keystore under [alias], made on first use. The key needs no
 * user authentication: every request carries the credential, and unlocking with a PIN or a
 * fingerprint comes later (architecture §13). [deleteKey] deletes it, so each user of a cipher needs
 * an alias of its own, such as [ACCOUNT_KEY_ALIAS].
 *
 * What it seals is the 12-byte IV the Keystore chose, then the ciphertext and its tag. The slot's
 * name is the associated data.
 */
class KeystoreCipher(
    private val alias: String,
) : SecretCipher {
    override fun seal(
        plain: ByteArray,
        slot: String,
    ): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        // The Keystore picks a random IV itself, and refuses one from the caller.
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(slot.toByteArray(Charsets.UTF_8))
        val sealed = cipher.doFinal(plain)
        val iv = cipher.iv
        if (iv.size != IV_BYTES) throw GeneralSecurityException("The Keystore chose a ${iv.size}-byte IV")
        return iv + sealed
    }

    override fun open(
        sealed: ByteArray,
        slot: String,
    ): ByteArray {
        // Too short to hold an IV and a tag: the Keystore would report it as a failure of its own, not as a bad tag.
        if (sealed.size < IV_BYTES + TAG_BITS / Byte.SIZE_BITS) throw AEADBadTagException("Too short to be sealed")
        val key = existingKey() ?: throw LostKeyException("The key is gone")
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, sealed, 0, IV_BYTES))
        cipher.updateAAD(slot.toByteArray(Charsets.UTF_8))
        return cipher.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES)
    }

    override fun deleteKey() = synchronized(KEYS) { keyStore().deleteEntry(alias) }

    /**
     * The key, made now if there is none. One thread at a time, in the whole app: two first seals
     * would otherwise each make a key, the second in place of the first, and what the first sealed
     * would never open again.
     */
    private fun key(): SecretKey = synchronized(KEYS) { existingKey() ?: newKey() }

    private fun existingKey(): SecretKey? = keyStore().getKey(alias, null) as? SecretKey

    private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

    private fun newKey(): SecretKey {
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec
                .Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(KEY_BITS)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        /** What making and deleting keys holds, whatever the alias. */
        val KEYS = Any()

        const val KEYSTORE = "AndroidKeyStore"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
        const val TAG_BITS = 128
        const val KEY_BITS = 256
    }
}
