package ru.motoservice.crm.update

import android.content.pm.PackageInstaller
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import ru.motoservice.crm.R

class InstallFailureTest {
    @Test
    fun `explains each way an install can end, and success needs no words`() {
        assertNull(installFailure(PackageInstaller.STATUS_SUCCESS))
        assertEquals(R.string.update_cancelled, installFailure(PackageInstaller.STATUS_FAILURE_ABORTED))
        assertEquals(R.string.update_failed_conflict, installFailure(PackageInstaller.STATUS_FAILURE_CONFLICT))
        assertEquals(R.string.update_failed_storage, installFailure(PackageInstaller.STATUS_FAILURE_STORAGE))
        assertEquals(R.string.update_failed_blocked, installFailure(PackageInstaller.STATUS_FAILURE_BLOCKED))
        assertEquals(R.string.update_failed, installFailure(PackageInstaller.STATUS_FAILURE_INVALID))
        assertEquals(R.string.update_failed, installFailure(PackageInstaller.STATUS_FAILURE))
    }
}
