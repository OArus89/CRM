package ru.motoservice.crm.ui

import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import ru.motoservice.crm.update.AppUpdates

class WipeCacheTest {
    @get:Rule
    val folder = TemporaryFolder()

    @Test
    fun `deletes everything cached but an update being downloaded`() {
        val cache = folder.newFolder("cache")
        cache.resolve(AppUpdates.DOWNLOAD_DIRECTORY).mkdirs()
        cache.resolve(AppUpdates.DOWNLOAD_DIRECTORY).resolve("motoservice.apk").writeText("apk")
        cache.resolve("photos/work-order-7").mkdirs()
        cache.resolve("photos/work-order-7/1.jpg").writeText("jpeg")
        cache.resolve("lookup.json").writeText("{}")

        wipeCache(cache, keep = setOf(AppUpdates.DOWNLOAD_DIRECTORY))

        assertEquals(listOf(AppUpdates.DOWNLOAD_DIRECTORY), cache.list()?.toList())
        assertEquals("apk", cache.resolve(AppUpdates.DOWNLOAD_DIRECTORY).resolve("motoservice.apk").readText())
    }
}
