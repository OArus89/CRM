package ru.motoservice.crm.uploads

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import ru.motoservice.crm.R
import ru.motoservice.crm.ui.ForgetDialog
import ru.motoservice.crm.ui.SignOutConfirm
import ru.motoservice.crm.ui.SignOutDialog
import ru.motoservice.crm.ui.UploadRow
import ru.motoservice.crm.ui.UploadsState
import ru.motoservice.crm.ui.inRussian
import ru.motoservice.crm.ui.theme.MotoServiceTheme

/**
 * What the app shows of the upload queue (docs/modules/work-orders.md, App): the list of the user's
 * unsent records, and what signing out and disconnecting ask while records wait.
 */
@RunWith(AndroidJUnit4::class)
class UploadsScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val done = mutableListOf<String>()

    @Test
    fun eachRecordSaysWhatItWaitsForAndOffersOnlyWhatCanBeDoneWithIt() {
        val rows =
            listOf(
                UploadRow("w1", KIND, "Chain replaced", UploadState.WAITING, refusal = null),
                UploadRow("s1", KIND, "Chain tensioned", UploadState.STUCK, refusal = null),
                UploadRow("r1", KIND, label = null, UploadState.REFUSED, refusal = "FORBIDDEN"),
            )
        compose.setContent {
            MotoServiceTheme {
                UploadsScreen(UploadsState(mine = rows), { done += "retry $it" }, { done += "delete $it" }, {}, Modifier.fillMaxSize())
            }
        }

        shows("Chain replaced")
        shows(string(R.string.uploads_waiting))
        shows("Chain tensioned")
        shows(string(R.string.uploads_stuck))
        shows(string(R.string.uploads_record))
        shows(string(R.string.uploads_refused))
        shows(string(R.string.uploads_refused_forbidden))
        compose.onAllNodesWithText(string(R.string.uploads_retry)).assertCountEquals(1)
        compose.onAllNodesWithText(string(R.string.uploads_delete)).assertCountEquals(2)
        compose.onNodeWithText(string(R.string.uploads_retry)).performScrollTo().performClick()
        compose.onAllNodesWithText(string(R.string.uploads_delete))[1].performScrollTo().performClick()
        assertEquals(listOf("retry s1", "delete r1"), done)
    }

    @Test
    fun withNoRecordsTheListSaysSo() {
        compose.setContent { MotoServiceTheme { UploadsScreen(UploadsState(), {}, {}, {}, Modifier.fillMaxSize()) } }

        shows(string(R.string.uploads_none))
    }

    @Test
    fun signingOutAsksWhetherToKeepTheRecordsAndDeletingThemAsksOnceMore() {
        var confirm by mutableStateOf<SignOutConfirm?>(SignOutConfirm.Keep(3))
        compose.setContent {
            MotoServiceTheme {
                SignOutDialog(
                    confirm,
                    onKeep = { done += "keep" },
                    onDelete = { confirm = SignOutConfirm.Delete(3) },
                    onConfirmDelete = { done += "delete" },
                    onCancel = { confirm = null },
                )
            }
        }

        shows(context.getString(R.string.sign_out_uploads, "3"))
        shows(string(R.string.sign_out_keep))
        shows(string(R.string.cancel))
        compose.onNodeWithText(string(R.string.sign_out_delete)).performClick()
        shows(russianPlural(3))
        compose.onNodeWithText(string(R.string.uploads_delete)).performClick()
        assertEquals(listOf("delete"), done)
    }

    /** Exactly one record is asked about in the singular: 21 take the singular noun, but not its pronoun. */
    @Test
    fun deletingAsksInRussianWhateverTheCount() {
        var count by mutableStateOf(1)
        compose.setContent {
            MotoServiceTheme { SignOutDialog(SignOutConfirm.Delete(count), {}, {}, {}, {}) }
        }

        shows(string(R.string.sign_out_delete_confirm_one))
        for (next in listOf(3, 5, 21)) {
            count = next
            shows(russianPlural(next))
        }
        assertNotEquals(string(R.string.sign_out_delete_confirm_one).replace("1", "21"), russianPlural(21))
    }

    @Test
    fun disconnectingCountsTheRecordsOnThePhoneAndSaysWhenSomeAreOthers() {
        var uploads by mutableStateOf(UploadsState())
        compose.setContent { MotoServiceTheme { ForgetDialog(uploads, {}, {}) } }

        shows(string(R.string.forget_text))
        shows(string(R.string.forget_confirm))
        uploads = UploadsState(onPhone = 2)
        shows(context.getString(R.string.forget_text_uploads, "2"))
        shows(string(R.string.forget_confirm_uploads))
        uploads = UploadsState(onPhone = 5, others = true)
        shows(context.getString(R.string.forget_text_uploads_others, "5"))
    }

    private fun russianPlural(count: Int) =
        inRussian(context).resources.getQuantityString(R.plurals.sign_out_delete_confirm, count, count.toString())

    private fun string(id: Int) = context.getString(id)

    private fun shows(text: String) {
        compose.onNodeWithText(text).assertIsDisplayed()
    }

    private companion object {
        const val KIND = "work_order.comment"
    }
}
