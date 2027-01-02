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
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import ru.motoservice.crm.MainActivity
import ru.motoservice.crm.R
import ru.motoservice.crm.account.DeviceSecrets
import ru.motoservice.crm.account.KeystoreCipher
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

    @After
    fun unpair() {
        PairedServerStore(context).clear()
        PreferenceSlots(context).clear()
        KeyStore.getInstance(KEYSTORE).apply { load(null) }.deleteEntry(KeystoreCipher.DEFAULT_ALIAS)
    }

    @Test
    fun anUnpairedPhoneOffersToScanThePairingCode() {
        PairedServerStore(context).clear()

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
     * credential unchanged, stays paired: Home says to restart the app, still offers to disconnect,
     * and the phone keeps all it had (#69). A key the Keystore won't decrypt with stands in for a
     * Keystore that fails for a moment.
     */
    @Test
    fun aPhoneWhoseKeystoreFailsStaysPairedAndSaysToRestart() {
        pairWithAServerNoOneReaches()
        val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        keyStore.deleteEntry(KeystoreCipher.DEFAULT_ALIAS)
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).run {
            init(
                KeyGenParameterSpec
                    .Builder(KeystoreCipher.DEFAULT_ALIAS, KeyProperties.PURPOSE_ENCRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build(),
            )
            generateKey()
        }
        val secrets = context.getSharedPreferences(SECRETS, Context.MODE_PRIVATE)
        val kept = secrets.all

        ActivityScenario.launch(MainActivity::class.java).use {
            waitFor(context.getString(R.string.account_secrets_unavailable))
            compose.onNodeWithText(context.getString(R.string.home_forget)).performScrollTo().assertIsDisplayed()
            compose.onNodeWithText(context.getString(R.string.sign_in_title)).assertDoesNotExist()
        }
        assertEquals(kept, secrets.all)
        assertNotNull(PairedServerStore(context).load())
    }

    /** Pairs the phone with a server at a name no DNS resolves, so that the phone finds no server at once. */
    private fun pairWithAServerNoOneReaches() {
        val ca =
            HeldCertificate
                .Builder()
                .certificateAuthority(0)
                .build()
        PairedServerStore(context).save(PairedServer(ca.certificate.encoded, 8443, listOf("nowhere.invalid")))
        DeviceSecrets(PreferenceSlots(context), KeystoreCipher()).saveCredential("device-credential-1")
    }

    private fun waitFor(text: String) {
        compose.waitUntil(TIMEOUT_MILLIS) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(text).assertIsDisplayed()
    }

    private companion object {
        const val TIMEOUT_MILLIS = 15_000L
        const val KEYSTORE = "AndroidKeyStore"
        const val SECRETS = "device_secrets"
    }
}
