package ru.motoservice.crm.account

import android.annotation.SuppressLint
import android.content.Context
import java.io.IOException
import java.security.GeneralSecurityException
import java.util.Base64
import javax.crypto.AEADBadTagException

/** Where sealed secrets are kept: a string for each slot. */
interface SecretSlots {
    fun read(slot: String): String?

    /**
     * Keeps [value] in [slot], or removes the slot for null, before it returns.
     *
     * @throws IOException when it can't.
     */
    fun write(
        slot: String,
        value: String?,
    )

    /** Removes every slot, before it returns. */
    fun clear()
}

/** The slots in the app's private preferences, which never leave the phone (backup_rules.xml). */
class PreferenceSlots(
    context: Context,
) : SecretSlots {
    private val preferences = context.getSharedPreferences("device_secrets", Context.MODE_PRIVATE)

    override fun read(slot: String): String? = preferences.getString(slot, null)

    override fun write(
        slot: String,
        value: String?,
    ) {
        val editor = preferences.edit()
        if (value == null) editor.remove(slot) else editor.putString(slot, value)
        if (!editor.commit()) throw IOException("The phone didn't keep the $slot")
    }

    // The KTX edit can't say whether the commit succeeded.
    @SuppressLint("UseKtx")
    override fun clear() {
        if (!preferences.edit().clear().commit()) throw IOException("The phone didn't forget its secrets")
    }
}

/**
 * The alias of the Keystore key that seals the account's secrets, and nothing else: forgetting them
 * deletes it ([DeviceSecrets.forgetAll]), so anything else the app seals needs a key of its own. The
 * name is the one paired phones already keep their key under.
 */
const val ACCOUNT_KEY_ALIAS = "device_secrets"

/**
 * The phone's device credential and session token, sealed by [cipher] (CLAUDE.md, Android app):
 * - the credential comes from pairing, and goes when the phone is revoked or forgets its server;
 * - the session token comes from signing in, with the id of the user whose it is, and both go when
 *   the session ends.
 *
 * A secret that will never open reads as none and is removed, and the phone then pairs or signs in
 * again: its key is gone, its tag check fails, or what is stored isn't Base64. Any other failure of
 * the Keystore may pass, as it does now and then on some phones, a runtime error too: reading then
 * throws a [GeneralSecurityException], and the secret stays for the next try (#69). A runtime error
 * from the Keystore goes no further than here, reading, writing or forgetting, so it never crashes
 * the app. Reading and writing block: call them off the main thread.
 */
class DeviceSecrets(
    private val slots: SecretSlots,
    private val cipher: SecretCipher,
) {
    /** @throws GeneralSecurityException when the Keystore fails to open it for now; it stays. */
    val credential: String? get() = read(CREDENTIAL)

    /** @throws GeneralSecurityException when the Keystore fails to open it for now; it stays. */
    val sessionToken: String? get() = read(SESSION)

    /**
     * The id of the user whose session token the phone keeps, so that it knows whose records are
     * whose after a restart, before the server says who is signed in (#168). None for a session
     * kept before the phone kept it.
     *
     * @throws GeneralSecurityException when the Keystore fails to open it for now; it stays.
     */
    val sessionUser: String? get() = read(SESSION_USER)

    /** @throws IOException or [GeneralSecurityException] when it can't keep it. */
    fun saveCredential(credential: String) = write(CREDENTIAL, credential)

    /**
     * Keeps the session [token] of the user [userId]: the user first, since the token alone decides
     * that someone is signed in, so that a token is never kept without its user.
     *
     * @throws IOException or [GeneralSecurityException] when it can't keep them.
     */
    fun saveSession(
        token: String,
        userId: String,
    ) {
        write(SESSION_USER, userId)
        write(SESSION, token)
    }

    /** Forgets the session token, then whose it was. */
    fun forgetSession() {
        slots.write(SESSION, null)
        slots.write(SESSION_USER, null)
    }

    /**
     * Removes every slot, and deletes the key as far as the Keystore lets it, so that the next secret
     * is sealed with a new key: a key the Keystore can no longer use goes with what it sealed, and
     * pairing again works (#69). Whatever deleting the key throws, a runtime error too, the slots go,
     * so that a phone disconnected while its keystore daemon restarts isn't left paired.
     *
     * @throws IOException when it can't remove the slots.
     */
    @Suppress("TooGenericExceptionCaught")
    fun forgetAll() {
        try {
            cipher.deleteKey()
        } catch (ignored: GeneralSecurityException) {
            // The slots go all the same; a key that stays seals the next secret, if it still can.
        } catch (ignored: RuntimeException) {
            // Likewise: a ProviderException, or the NullPointerException of a restarting keystore daemon.
        }
        slots.clear()
    }

    // A runtime error from the Keystore, such as a ProviderException or the NullPointerException of a
    // restarting keystore daemon, fails the write as any other failure does, and not the app with it.
    @Suppress("TooGenericExceptionCaught")
    private fun write(
        slot: String,
        value: String,
    ) {
        val sealed =
            try {
                cipher.seal(value.toByteArray(Charsets.UTF_8), slot)
            } catch (error: RuntimeException) {
                // The caller handles GeneralSecurityException: the write isn't kept.
                throw GeneralSecurityException("The Keystore refused to seal the $slot", error)
            }
        slots.write(slot, Base64.getEncoder().encodeToString(sealed))
    }

    private fun read(slot: String): String? {
        val stored = slots.read(slot) ?: return null
        val sealed =
            try {
                Base64.getDecoder().decode(stored)
            } catch (ignored: IllegalArgumentException) {
                // Not Base64: written by something else.
                null
            }
        val opened = sealed?.let { open(it, slot) }
        if (opened == null) {
            try {
                slots.write(slot, null)
            } catch (ignored: IOException) {
                // It reads as none all the same, and goes with the next write or wipe.
            }
            return null
        }
        return String(opened, Charsets.UTF_8)
    }

    /**
     * What [cipher] opens of [sealed], or null if it never will.
     *
     * @throws GeneralSecurityException when the Keystore fails otherwise, which may pass. A runtime
     *   error is one too, rather than a crash: a [java.security.ProviderException], the
     *   NullPointerException of a restarting keystore daemon, or keystore2's
     *   IllegalThreadStateException.
     */
    @Suppress("TooGenericExceptionCaught")
    private fun open(
        sealed: ByteArray,
        slot: String,
    ): ByteArray? =
        try {
            cipher.open(sealed, slot)
        } catch (ignored: AEADBadTagException) {
            // Changed, cut short, or sealed for another slot or with another key.
            null
        } catch (ignored: LostKeyException) {
            null
        } catch (error: RuntimeException) {
            // The caller handles GeneralSecurityException: the secret stays for the next try.
            throw GeneralSecurityException("The Keystore failed to open the $slot", error)
        }

    private companion object {
        const val CREDENTIAL = "device_credential"
        const val SESSION = "session_token"
        const val SESSION_USER = "session_user"
    }
}
