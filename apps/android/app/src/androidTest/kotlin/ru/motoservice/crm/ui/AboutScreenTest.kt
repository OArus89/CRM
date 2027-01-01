package ru.motoservice.crm.ui

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import ru.motoservice.crm.MainActivity
import ru.motoservice.crm.R
import ru.motoservice.crm.pairing.PairedServerStore

@RunWith(AndroidJUnit4::class)
class AboutScreenTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    @Before
    fun unpair() {
        PairedServerStore(context).clear()
    }

    /** About shows the licences of the app's libraries, from the notices the build writes (#44). */
    @Test
    fun aboutShowsTheLicencesOfTheAppsLibraries() {
        ActivityScenario.launch(MainActivity::class.java).use {
            val about = context.getString(R.string.about_title)
            waitFor(about)
            compose.onNodeWithText(about).performClick()
            waitFor(context.getString(R.string.about_licences))
            // The first library, in the order of their names, under the heading of the notices.
            val heading = "MotoService CRM: the third-party software in the Android app"
            compose.waitUntil(TIMEOUT_MILLIS) { compose.onAllNodesWithText(heading, substring = true).fetchSemanticsNodes().isNotEmpty() }
            val firstLibrary = hasText("androidx.activity:activity ", substring = true)
            compose.onNodeWithTag(ABOUT_LIST).performScrollToNode(firstLibrary)
            compose.onNode(firstLibrary).assertIsDisplayed()

            compose.onNodeWithTag(ABOUT_LIST).performScrollToNode(hasText(context.getString(R.string.back)))
            compose.onNodeWithText(context.getString(R.string.back)).performClick()
            waitFor(context.getString(R.string.home_not_paired))
        }
    }

    private fun waitFor(text: String) {
        compose.waitUntil(TIMEOUT_MILLIS) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }

    private companion object {
        const val TIMEOUT_MILLIS = 15_000L
    }
}
