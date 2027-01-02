package ru.motoservice.buildlogic

import org.gradle.api.GradleException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class NoticesTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val apache = DeclaredLicence("The Apache Software License, Version 2.0", "http://www.apache.org/licenses/LICENSE-2.0.txt")
    private val mit = DeclaredLicence("MIT", "https://opensource.org/licenses/MIT")

    private fun library(
        coordinates: String,
        vararg licences: DeclaredLicence,
        texts: List<NoticeText> = emptyList(),
        bundled: List<NoticeText> = emptyList(),
    ) = Library(coordinates, null, null, licences.toList(), texts, bundled)

    private fun failure(libraries: List<Library>): String =
        assertThrows(GradleException::class.java) { noticesText(libraries, APACHE_TEXT_FIXTURE, ships = true) }.message.orEmpty()

    @Test
    fun aLibraryUnderApacheWithNoCopyPointsToTheOneAtTheEnd() {
        val text = noticesText(listOf(library("com.example:lib:1.0", apache)), APACHE_TEXT_FIXTURE, ships = true)
        assertTrue(text, text.contains("com.example:lib 1.0 (Apache License 2.0)\n\n--- The Apache License 2.0, at the end of this file."))
        assertTrue(text.trimEnd().endsWith("Apache License 2.0\n\n${APACHE_TEXT_FIXTURE.trim('\n').trimEnd()}"))
    }

    @Test
    fun aCopyOfTheApacheLicenceIsNotRepeated() {
        val copy = NoticeText("META-INF/LICENSE.txt", APACHE_TEXT_FIXTURE.replace("\n", "\r\n   "))
        val text = noticesText(listOf(library("com.example:lib:1.0", apache, texts = listOf(copy))), APACHE_TEXT_FIXTURE, ships = true)
        assertTrue(text, text.contains("--- META-INF/LICENSE.txt\n\nThe Apache License 2.0, at the end of this file."))
        assertEquals(1, Regex("TERMS AND CONDITIONS").findAll(text).count())
    }

    @Test
    fun aLicenceThatNamesItsAuthorsNeedsTheLibrarysOwnCopy() {
        assertTrue(failure(listOf(library("com.example:mit:2.0", mit))).contains("com.example:mit:2.0: no copy of its MIT License"))
        val own = NoticeText("META-INF/LICENSE", MIT_TEXT)
        val text = noticesText(listOf(library("com.example:mit:2.0", mit, texts = listOf(own))), APACHE_TEXT_FIXTURE, ships = true)
        assertTrue(text, text.contains("com.example:mit 2.0 (MIT License)\n\n--- META-INF/LICENSE\n\n$MIT_TEXT"))
    }

    @Test
    fun namesEveryLibraryThatStopsIt() {
        val message =
            failure(
                listOf(
                    library("com.example:unknown:1.0", DeclaredLicence("Some Licence", "https://example.com/licence")),
                    library("com.example:none:1.0"),
                    library("com.example:fine:1.0", apache),
                ),
            )
        assertTrue(message, message.contains("com.example:unknown:1.0: a licence this build doesn't know, Some Licence (https://example.com/licence)"))
        assertTrue(message, message.contains("com.example:none:1.0: neither its POM nor its parents' declare a licence"))
        assertFalse(message, message.contains("com.example:fine"))
    }

    @Test
    fun googlesTermsAreNamedWithTheirAddress() {
        val terms = DeclaredLicence("ML Kit Terms of Service", "https://developers.google.com/ml-kit/terms/v2")
        val text = noticesText(listOf(library("com.google.mlkit:lib:1.0", terms)), APACHE_TEXT_FIXTURE, ships = true)
        assertTrue(text, text.contains("com.google.mlkit:lib 1.0 (ML Kit Terms of Service)\n\n--- ML Kit Terms of Service: https://developers.google.com/ml-kit/terms/v2"))
        val nameOnly = noticesText(listOf(library("com.google.mlkit:lib:1.0", DeclaredLicence("ML Kit Terms of Service", null))), APACHE_TEXT_FIXTURE, ships = true)
        assertTrue(nameOnly, nameOnly.contains("--- ML Kit Terms of Service: https://developers.google.com/ml-kit/terms\n"))
    }

    @Test
    fun theCodeGoogleBundlesComesOnceForEachText() {
        val zlib = NoticeText("zlib", "zlib licence text")
        val text =
            noticesText(
                listOf(
                    library("com.google.a:a:1.0", apache, bundled = listOf(zlib, NoticeText("AndroidX core", APACHE_TEXT_FIXTURE))),
                    library("com.google.b:b:2.0", apache, bundled = listOf(NoticeText("zlib (again)", "zlib  licence\ntext"))),
                ),
                APACHE_TEXT_FIXTURE,
                ships = true,
            )
        assertTrue(text, text.contains("--- The code it bundles: under \"The code that Google's libraries bundle\", below."))
        assertTrue(text, text.contains("zlib, zlib (again) (in com.google.a:a 1.0, com.google.b:b 2.0)\n\nzlib licence text"))
        assertTrue(text, text.contains("AndroidX core (in com.google.a:a 1.0)\n\nThe Apache License 2.0, at the end of this file."))
    }

    @Test
    fun aLibraryTakesItsTextsFromEachOfItsFilesAndFromTheSuppliedOnes() {
        val supplied = folder.newFolder("licences")
        supplied.resolve("com.example/lib@1.0").mkdirs()
        supplied.resolve("com.example/lib@1.0/extra-LICENSE.txt").writeText(MIT_TEXT)
        val aar = folder.newFile("lib.aar").withBytes(zip(mapOf("META-INF/NOTICE" to "Notice".toByteArray())))
        val poms = mapOf("com.example:lib:1.0" to Pom("com.example:lib:1.0", null, "Lib", "https://example.com", listOf(mit)))
        val libraries = libraries(listOf("com.example:lib:1.0" to aar, "com.example:lib:1.0" to aar), poms, supplied, ships = true)
        assertEquals(
            listOf(
                Library(
                    "com.example:lib:1.0",
                    "Lib",
                    "https://example.com",
                    listOf(mit),
                    listOf(NoticeText("META-INF/NOTICE", "Notice"), NoticeText("apps/android/licences/com.example/lib@1.0/extra-LICENSE.txt", MIT_TEXT)),
                    emptyList(),
                ),
            ),
            libraries,
        )
    }

    @Test
    fun aLibraryWhosePomDeclaresNoLicenceTakesItsParents() {
        val poms =
            listOf(
                Pom("com.example:child:1.0", "com.example:parent:3", null, null, emptyList()),
                Pom("com.example:parent:3", "com.example:grandparent:9", null, null, listOf(apache)),
                Pom("com.example:grandparent:9", null, null, null, listOf(mit)),
            ).associateBy { it.coordinates }
        val jar = folder.newFile("child.jar").withBytes(zip(emptyMap()))
        assertEquals(listOf(apache), libraries(listOf("com.example:child:1.0" to jar), poms, folder.newFolder("licences"), true).single().licences)
    }

    @Test
    fun failsOnALibraryWithNoPom() {
        val jar = folder.newFile("lib.jar").withBytes(zip(emptyMap()))
        val message =
            assertThrows(GradleException::class.java) {
                libraries(listOf("com.example:other:2.0" to jar), emptyMap(), folder.newFolder("licences"), false)
            }.message.orEmpty()
        assertTrue(message, message.contains("com.example:other:2.0: no POM"))
    }

    @Test
    fun theVariantThatShipsFailsOnSuppliedTextsThatGoNowhere() {
        val supplied = folder.newFolder("licences")
        for (name in listOf("com.example/lib@0.9", "com.example/kmp@1.0", "com.example/gone@3.0", "com.example/no-version")) {
            supplied.resolve(name).mkdirs()
        }
        val jar = folder.newFile("lib.jar").withBytes(zip(emptyMap()))
        val artifacts = listOf("com.example:lib:1.0" to jar, "com.example:kmp-android:1.0" to jar)
        val poms = artifacts.associate { (coordinates, _) -> coordinates to Pom(coordinates, null, null, null, listOf(apache)) }
        val message = assertThrows(GradleException::class.java) { libraries(artifacts, poms, supplied, true) }.message.orEmpty()
        assertTrue(message, message.contains("apps/android/licences/com.example/lib@0.9 is for 0.9, and the app has com.example:lib at 1.0"))
        assertTrue(message, message.contains("apps/android/licences/com.example/kmp@1.0 names no library of the app, whose artifacts are com.example/kmp-android"))
        assertTrue(message, message.lines().contains("apps/android/licences/com.example/gone@3.0 names no library of the app"))
        assertTrue(message, message.contains("apps/android/licences/com.example/no-version is not a folder named <group>/<module>@<version>"))
        // Another variant takes the texts that match it, and no more.
        assertEquals(2, libraries(artifacts, poms, supplied, false).size)
    }

    @Test
    fun listsTheLibrariesByGroupThenModule() {
        val text =
            noticesText(
                listOf(library("org.example:a:1.0", apache), library("com.example:lib-ktx:1.0", apache), library("com.example:lib:1.0", apache)),
                APACHE_TEXT_FIXTURE,
                ships = true,
            )
        val order = listOf("com.example:lib 1.0", "com.example:lib-ktx 1.0", "org.example:a 1.0").map { text.indexOf("\n$it (") }
        assertEquals(order.sorted(), order)
        assertFalse(order.contains(-1))
    }

    @Test
    fun onlyTheVariantThatShipsNeedsTheTextOfAnMitLicence() {
        // In a variant that doesn't ship, the library may be at a version no supplied folder names.
        val libraries = listOf(library("com.example:mit:2.0", mit))
        assertTrue(noticesText(libraries, APACHE_TEXT_FIXTURE, ships = false).contains("com.example:mit 2.0 (MIT License)"))
        val message = assertThrows(GradleException::class.java) { noticesText(libraries, APACHE_TEXT_FIXTURE, ships = true) }.message.orEmpty()
        assertTrue(message, message.contains("com.example:mit:2.0: no copy of its MIT License"))
    }

    @Test
    fun refusesAnApacheTextThatIsNotTheLicence() {
        assertThrows(GradleException::class.java) { noticesText(emptyList(), "", ships = true) }
    }
}
