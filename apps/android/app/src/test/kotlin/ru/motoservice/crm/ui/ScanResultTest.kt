package ru.motoservice.crm.ui

import com.google.mlkit.vision.barcode.common.Barcode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import ru.motoservice.crm.R
import ru.motoservice.crm.account.AccountState
import ru.motoservice.crm.account.SignedInUser
import ru.motoservice.crm.api.generated.ScanMatch
import ru.motoservice.crm.api.generated.ScanResolution
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.scan.ScannedCode
import ru.motoservice.crm.vehicles.VehicleCardState

/** What shows once a scan is resolved, and how long it shows (docs/modules/vehicles.md, App). */
class ScanResultTest {
    private val resolving = Screen.ScanResult(ScannedCode("JH2PC40A0XM000001", Barcode.FORMAT_CODE_39), ScanOutcome.Resolving)

    @Test
    fun `the only match, a vehicle, opens its card, which shows no vehicle until it loads`() {
        val resolved = resolving.resolved(ScanOutcome.Resolved(ScanResolution("vin", listOf(HONDA))))

        assertEquals(Screen.VehicleCard("v1"), resolved)
        assertEquals(VehicleCardState.Loading, (resolved as Screen.VehicleCard).card)
        // Back goes Home, as from any scan's result.
        assertNull(resolved.matches)
    }

    @Test
    fun `several vehicles are listed to choose from, and anything else shows as it did`() {
        val two = ScanOutcome.Resolved(ScanResolution("vin", listOf(HONDA, HONDA.copy(id = "v2", title = "Honda CB500X, 2019"))))
        val none = ScanOutcome.Resolved(ScanResolution("vin", emptyList()))
        val workOrder = ScanOutcome.Resolved(ScanResolution("workshop_label", listOf(ScanMatch("work_order", "w1", "WO-0001"))))

        listOf(two, none, workOrder, ScanOutcome.Forbidden, ScanOutcome.Unreachable, ScanOutcome.Failed("INTERNAL")).forEach {
            assertEquals(resolving.copy(outcome = it), resolving.resolved(it))
        }
    }

    @Test
    fun `a vehicle's card, with its client, ends with the session, whatever ended it`() {
        val card = UiState(loaded = true, screen = Screen.VehicleCard("v1"), account = signedIn, server = server)

        assertEquals(Screen.Home, card.withAccount(AccountState.SignedOut()).screen)
        assertEquals(Notice.Text(R.string.account_session_ended), card.withAccount(AccountState.SignedOut(sessionEnded = true)).notice)
        assertEquals(Notice.Text(R.string.account_revoked), card.withAccount(AccountState.Unpaired(revoked = true)).notice)
        assertEquals(Screen.Home, card.withAccount(AccountState.Unpaired(revoked = true)).screen)
        // The server saying again who is signed in changes nothing.
        assertEquals(card.screen, card.withAccount(signedIn).screen)
    }

    private companion object {
        val HONDA = ScanMatch("vehicle", "v1", "Honda CB500X, 2021")
        val server = PairedServer(byteArrayOf(1, 2, 3), 8443, listOf("192.168.1.10"))
        val signedIn = AccountState.SignedIn(SignedInUser("Anna Petrova", setOf("scan.resolve", "vehicles.read")))
    }
}
