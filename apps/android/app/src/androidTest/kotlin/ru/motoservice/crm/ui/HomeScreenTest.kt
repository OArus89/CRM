package ru.motoservice.crm.ui

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import okhttp3.tls.HeldCertificate
import org.junit.After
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

@RunWith(AndroidJUnit4::class)
class HomeScreenTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    @After
    fun unpair() {
        PairedServerStore(context).clear()
        PreferenceSlots(context).clear()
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
        val ca =
            HeldCertificate
                .Builder()
                .certificateAuthority(0)
                .build()
        // A name no DNS resolves, so the phone finds no server at once.
        PairedServerStore(context).save(PairedServer(ca.certificate.encoded, 8443, listOf("nowhere.invalid")))
        DeviceSecrets(PreferenceSlots(context), KeystoreCipher()).saveCredential("device-credential-1")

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

    private fun waitFor(text: String) {
        compose.waitUntil(TIMEOUT_MILLIS) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(text).assertIsDisplayed()
    }

    private companion object {
        const val TIMEOUT_MILLIS = 15_000L
    }
}
