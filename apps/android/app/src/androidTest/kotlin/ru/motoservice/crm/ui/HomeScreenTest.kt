package ru.motoservice.crm.ui

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import ru.motoservice.crm.MainActivity
import ru.motoservice.crm.R
import ru.motoservice.crm.pairing.PairedServerStore

@RunWith(AndroidJUnit4::class)
class HomeScreenTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext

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

    private companion object {
        const val TIMEOUT_MILLIS = 5_000L
    }
}
