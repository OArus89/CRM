package ru.motoservice.crm.ui

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import ru.motoservice.crm.MainActivity
import ru.motoservice.crm.R
import ru.motoservice.crm.account.ACCOUNT_KEY_ALIAS
import ru.motoservice.crm.account.AccountNotice
import ru.motoservice.crm.account.DeviceSecrets
import ru.motoservice.crm.account.KeystoreCipher
import ru.motoservice.crm.account.PreferenceNotices
import ru.motoservice.crm.account.PreferenceSlots
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.pairing.PairedServerStore
import java.security.KeyStore
import javax.crypto.KeyGenerator

@RunWith(AndroidJUnit4::class)
class HomeScreenTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    @Before
    fun start() = forgetAll()

    @After
    fun stop() = forgetAll()

    @Test
    fun anUnpairedPhoneOffersToScanThePairingCode() {
        ActivityScenario.launch(MainActivity::class.java).use {
            val notPaired = context.getString(R.string.home_not_paired)
            // Home shows once the stored pairing has been read, off the main thread.
            compose.waitUntil(TIMEOUT_MILLIS) { compose.onAllNodesWithText(notPaired).fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText(notPaired).assertIsDisplayed()
            compose.onNodeWithText(context.getString(R.string.home_pair_button)).assertIsDisplayed()
        }
    }

    /**
     * A paired phone that no one signed in on asks to sign in. Empty fields aren't sent, and when
     * the server can't be reached the form says so and keeps what was typed (spec §15, case 11).
     */
    @Test
    fun aPairedPhoneAsksToSignInAndKeepsWhatWasTypedWhenNoServerAnswers() {
        pairWithAServerNoOneReaches()

        ActivityScenario.launch(MainActivity::class.java).use {
            val signIn = context.getString(R.string.sign_in_button)
            waitFor(context.getString(R.string.sign_in_title))
            compose.onNodeWithText(signIn).performClick()
            waitFor(context.getString(R.string.sign_in_empty))

            compose.onNodeWithText(context.getString(R.string.sign_in_login)).performTextInput("anna")
            compose.onNodeWithText(context.getString(R.string.sign_in_password)).performTextInput("secret")
            compose.onNodeWithText(signIn).performClick()

            waitFor(context.getString(R.string.sign_in_unreachable))
            compose.onNodeWithText("anna").assertIsDisplayed()
            compose.onNodeWithText(context.getString(R.string.signed_in)).assertDoesNotExist()
        }
    }

    /**
     * A paired phone whose Keystore fails to open the credential, though its key is there and the
     * credential unchanged, stays paired: Home says so, offers to retry and to disconnect, and the
     * phone keeps all it had (#69). A retry that fails too says so.
     */
    @Test
    fun aPhoneWhoseKeystoreFailsStaysPairedAndOffersToRetry() {
        pairWithAServerNoOneReaches()
        failKeystore()
        val kept = storedSecrets()
        assertEquals(setOf(CREDENTIAL_SLOT), kept.keys)

        ActivityScenario.launch(MainActivity::class.java).use {
            waitFor(context.getString(R.string.account_secrets_unavailable))
            compose.onNodeWithText(context.getString(R.string.retry)).performScrollTo().assertIsDisplayed()
            compose.onNodeWithText(context.getString(R.string.home_forget)).performScrollTo().assertIsDisplayed()
            compose.onNodeWithText(context.getString(R.string.sign_in_title)).assertDoesNotExist()
            compose.onNodeWithText(context.getString(R.string.retry)).performScrollTo().performClick()
            waitFor(context.getString(R.string.account_secrets_not_read))
        }
        assertEquals(kept, storedSecrets())
        assertNotNull(PairedServerStore(context).load())
    }

    /** Once the Keystore works again, the retry button reads the secrets, and the phone asks to sign in (#69). */
    @Test
    fun retryingReadsTheSecretsOnceTheKeystoreWorksAgain() {
        pairWithAServerNoOneReaches()
        failKeystore()

        ActivityScenario.launch(MainActivity::class.java).use {
            waitFor(context.getString(R.string.account_secrets_unavailable))
            repairKeystore()
            compose.onNodeWithText(context.getString(R.string.retry)).performScrollTo().performClick()
            waitFor(context.getString(R.string.sign_in_title))
        }
    }

    /** So does coming back to the app, which keeps its screen and never starts again (#69). */
    @Test
    fun comingBackToTheAppReadsTheSecretsOnceTheKeystoreWorksAgain() {
        pairWithAServerNoOneReaches()
        failKeystore()

        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            waitFor(context.getString(R.string.account_secrets_unavailable))
            repairKeystore()
            scenario.moveToState(Lifecycle.State.CREATED)
            scenario.moveToState(Lifecycle.State.RESUMED)
            waitFor(context.getString(R.string.sign_in_title))
        }
    }

    /**
     * What the phone learned while no screen was open, such as a revocation a worker found, shows on
     * the next screen, and only there: the screen after says nothing of it (#168).
     */
    @Test
    fun aRevocationFoundWhileNoScreenWasOpenShowsOnTheNextScreenOnce() {
        PreferenceNotices(context).write(AccountNotice(revoked = true, droppedUploads = 2))
        val revoked = context.getString(R.string.account_revoked_uploads, "2")

        ActivityScenario.launch(MainActivity::class.java).use {
            waitFor(revoked)
            compose.waitUntil(TIMEOUT_MILLIS) { PreferenceNotices(context).read() == null }
        }
        ActivityScenario.launch(MainActivity::class.java).use {
            waitFor(context.getString(R.string.home_not_paired))
            compose.onNodeWithText(revoked).assertDoesNotExist()
        }
    }

    /** Pairs the phone with a server at a name no DNS resolves, so that the phone finds no server at once. */
    private fun pairWithAServerNoOneReaches() {
        val ca =
            HeldCertificate
                .Builder()
                .certificateAuthority(0)
                .build()
        PairedServerStore(context).save(PairedServer(ca.certificate.encoded, 8443, listOf("nowhere.invalid")))
        DeviceSecrets(PreferenceSlots(context), KeystoreCipher(ACCOUNT_KEY_ALIAS)).saveCredential(CREDENTIAL)
    }

    /**
     * Puts a key the Keystore won't decrypt with in place of the app's, and leaves the credential as
     * it was sealed: opening it fails with neither a lost key nor a bad tag, as a Keystore that fails
     * for a moment does.
     */
    private fun failKeystore() {
        keyStore().deleteEntry(ACCOUNT_KEY_ALIAS)
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).run {
            init(
                KeyGenParameterSpec
                    .Builder(ACCOUNT_KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build(),
            )
            generateKey()
        }
    }

    /** Seals the credential again with a key that works, as if the Keystore had recovered. */
    private fun repairKeystore() {
        keyStore().deleteEntry(ACCOUNT_KEY_ALIAS)
        DeviceSecrets(PreferenceSlots(context), KeystoreCipher(ACCOUNT_KEY_ALIAS)).saveCredential(CREDENTIAL)
    }

    private fun storedSecrets(): Map<String, *> = context.getSharedPreferences(SECRETS, Context.MODE_PRIVATE).all

    private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

    private fun forgetAll() {
        PairedServerStore(context).clear()
        PreferenceSlots(context).clear()
        PreferenceNotices(context).write(null)
        keyStore().deleteEntry(ACCOUNT_KEY_ALIAS)
    }

    private fun waitFor(text: String) {
        compose.waitUntil(TIMEOUT_MILLIS) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(text).assertIsDisplayed()
    }

    private companion object {
        const val TIMEOUT_MILLIS = 15_000L
        const val KEYSTORE = "AndroidKeyStore"
        const val SECRETS = "device_secrets"
        const val CREDENTIAL_SLOT = "device_credential"
        const val CREDENTIAL = "device-credential-1"
    }
}
