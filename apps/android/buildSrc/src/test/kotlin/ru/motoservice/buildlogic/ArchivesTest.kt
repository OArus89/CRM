package ru.motoservice.buildlogic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ArchivesTest {
    @get:Rule
    val folder = TemporaryFolder()

    @Test
    fun findsTheLicenceAndNoticeFilesOfAnAarAndOfTheJarsInIt() {
        val classes = zip(mapOf("META-INF/NOTICE" to "Notice".toByteArray(), "org/example/License.class" to byteArrayOf(1)))
        val aar =
            folder.newFile("lib.aar").withBytes(
                zip(
                    mapOf(
                        "META-INF/androidx/lib/LICENSE.txt" to "Licence".toByteArray(),
                        "res/values/values.xml" to "<resources/>".toByteArray(),
                        "classes.jar" to classes,
                        "licenses/COPYING-old" to "Copying".toByteArray(),
                    ),
                ),
            )
        val texts = archiveTexts(aar)
        assertEquals(
            listOf(
                NoticeText("META-INF/androidx/lib/LICENSE.txt", "Licence"),
                NoticeText("classes.jar!/META-INF/NOTICE", "Notice"),
                NoticeText("licenses/COPYING-old", "Copying"),
            ),
            texts.own,
        )
        assertEquals(emptyList<NoticeText>(), texts.bundled)
    }

    @Test
    fun readsGoogleNoticesByTheirPlacesInBytes() {
        // An accented letter takes two bytes in UTF-8, so a count of characters would place the second text wrong.
        val (index, texts) = googleNoticeFiles(mapOf("First" to "Licence d\u00e9j\u00e0 vue", "Second" to "Second's text"))
        val aar = folder.newFile("google.aar").withBytes(zip(mapOf("third_party_licenses.json" to index, "third_party_licenses.txt" to texts)))
        assertEquals(listOf(NoticeText("First", "Licence d\u00e9j\u00e0 vue"), NoticeText("Second", "Second's text")), archiveTexts(aar).bundled)
    }

    @Test
    fun refusesGoogleNoticesThatPointOutsideTheirTexts() {
        assertThrows(IllegalStateException::class.java) {
            googleNotices("""{"Broken": {"length": 50, "start": 10}}""".toByteArray(), ByteArray(20), "lib.aar!/")
        }
        val aar = folder.newFile("half.aar").withBytes(zip(mapOf("third_party_licenses.json" to "{}".toByteArray())))
        assertThrows(IllegalStateException::class.java) { archiveTexts(aar) }
    }
}
