package ru.motoservice.buildlogic

import org.w3c.dom.Element
import java.io.ByteArrayInputStream
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory

/** What the notices take from a POM. */
data class Pom(
    /** `group:module:version`, with the group and version its parent gives when it gives none. */
    val coordinates: String,
    /** The parent POM's `group:module:version`. */
    val parent: String?,
    val name: String?,
    val url: String?,
    val licences: List<DeclaredLicence>,
)

/** Reads a POM. It comes from a repository, so it may declare no DTD, which could reach for files. */
fun parsePom(bytes: ByteArray): Pom {
    val factory =
        DocumentBuilderFactory.newInstance().apply {
            setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
            setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true)
            isXIncludeAware = false
            isExpandEntityReferences = false
        }
    val project = factory.newDocumentBuilder().parse(ByteArrayInputStream(bytes)).documentElement
    val parent = project.child("parent")
    val parentGroup = parent?.text("groupId")
    val parentVersion = parent?.text("version")
    val group = project.text("groupId") ?: parentGroup
    val version = project.text("version") ?: parentVersion
    return Pom(
        coordinates = "$group:${project.text("artifactId")}:$version",
        parent = parent?.let { "$parentGroup:${it.text("artifactId")}:$parentVersion" },
        name = project.text("name"),
        url = project.text("url"),
        licences =
            project.child("licenses")?.children("license").orEmpty().map {
                DeclaredLicence(it.text("name"), it.text("url"))
            },
    )
}

private fun Element.children(name: String): List<Element> =
    (0 until childNodes.length).map { childNodes.item(it) }.filterIsInstance<Element>().filter { it.tagName == name }

private fun Element.child(name: String): Element? = children(name).firstOrNull()

private fun Element.text(name: String): String? = child(name)?.textContent?.trim()?.takeIf { it.isNotEmpty() }
