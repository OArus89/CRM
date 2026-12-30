package ru.motoservice.crm.pairing

import android.content.Context
import androidx.core.content.edit
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PairedServerStoreTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val preferences = context.getSharedPreferences("paired_server", Context.MODE_PRIVATE)

    @After
    fun clear() {
        PairedServerStore(context).clear()
    }

    @Test
    fun aRecordTheAppCantReadIsClearedNotACrash() {
        // Not Base64; Base64 but no certificate.
        for (ca in listOf("not base64 !", "AAAA")) {
            preferences.edit(commit = true) {
                putString("ca_certificate", ca)
                putInt("https_port", 8443)
                putString("hosts", "10.0.0.2")
            }

            assertNull(ca, PairedServerStore(context).load())
            assertTrue(ca, preferences.all.isEmpty())
        }
    }
}
