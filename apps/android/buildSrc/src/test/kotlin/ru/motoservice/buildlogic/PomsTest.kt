package ru.motoservice.buildlogic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class PomsTest {
    @Test
    fun readsWhatTheNoticesNeed() {
        val pom =
            parsePom(
                """
                <project xmlns="http://maven.apache.org/POM/4.0.0">
                  <modelVersion>4.0.0</modelVersion>
                  <groupId>com.example</groupId>
                  <artifactId>lib</artifactId>
                  <version>1.2.3</version>
                  <name>Lib</name>
                  <url>https://example.com/lib</url>
                  <licenses>
                    <license><name>MIT</name><url>https://opensource.org/licenses/MIT</url></license>
                    <license><name>Apache-2.0</name></license>
                  </licenses>
                  <build><plugins><plugin><configuration><licenses><license><name>GPL</name></license></licenses></configuration></plugin></plugins></build>
                </project>
                """.trimIndent().toByteArray(),
            )
        assertEquals("com.example:lib:1.2.3", pom.coordinates)
        assertNull(pom.parent)
        assertEquals("Lib", pom.name)
        assertEquals("https://example.com/lib", pom.url)
        assertEquals(listOf(DeclaredLicence("MIT", "https://opensource.org/licenses/MIT"), DeclaredLicence("Apache-2.0", null)), pom.licences)
    }

    @Test
    fun takesTheGroupAndVersionItLeavesOutFromItsParent() {
        val pom =
            parsePom(
                """
                <project>
                  <parent><groupId>com.example</groupId><artifactId>parent</artifactId><version>7</version></parent>
                  <artifactId>child</artifactId>
                </project>
                """.trimIndent().toByteArray(),
            )
        assertEquals("com.example:child:7", pom.coordinates)
        assertEquals("com.example:parent:7", pom.parent)
        assertEquals(emptyList<DeclaredLicence>(), pom.licences)
    }

    @Test
    fun refusesADoctype() {
        val pom = """<?xml version="1.0"?><!DOCTYPE project [<!ENTITY x SYSTEM "file:///etc/passwd">]><project><name>&x;</name></project>"""
        assertThrows(Exception::class.java) { parsePom(pom.toByteArray()) }
    }
}
