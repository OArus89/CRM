package ru.motoservice.buildlogic

import org.gradle.api.GradleException
import java.io.File

/** The file the notices are in, in the app's assets, where its About screen reads them. */
const val NOTICES_FILE = "THIRD-PARTY-NOTICES.txt"

/** The Apache License 2.0, in the folder of supplied texts, for the libraries under it that ship no copy. */
const val APACHE_TEXT = "Apache-2.0.txt"

/** A library of the app, with what the notices say about it. */
data class Library(
    /** `group:module:version`. */
    val coordinates: String,
    val name: String?,
    val url: String?,
    /** The licences its POM declares, or its nearest parent's when it declares none. */
    val licences: List<DeclaredLicence>,
    /** Its own licence and notice files, then the ones apps/android/licences supplies for it. */
    val texts: List<NoticeText>,
    /** Google's notices for the code it bundles. */
    val bundled: List<NoticeText>,
)

/**
 * The libraries of [artifacts], each the `group:module:version` of an artifact with its file, as
 * [poms] and [supplied] (apps/android/licences) describe them. A library may come more than once,
 * with the same file or another. Fails on an artifact that isn't a Maven module's or has no POM, and
 * on a supplied folder for another version of one of the libraries.
 */
fun libraries(
    artifacts: List<Pair<String, File>>,
    poms: Map<String, Pom>,
    supplied: File,
): List<Library> {
    val problems = mutableListOf<String>()
    val libraries =
        artifacts.groupBy({ it.first }, { it.second }).mapNotNull { (coordinates, files) ->
            val pom = poms[coordinates]
            if (pom == null) {
                problems += "$coordinates: no POM, so no licence either. Is it a Maven module?"
                return@mapNotNull null
            }
            val texts = files.distinct().map { archiveTexts(it) }
            Library(
                coordinates,
                pom.name,
                pom.url,
                declaredLicences(pom, poms),
                texts.flatMap { it.own }.distinct() + suppliedTexts(supplied, coordinates),
                texts.flatMap { it.bundled }.distinct(),
            )
        }
    val versions = artifacts.associate { (coordinates, _) -> coordinates.substringBeforeLast(':') to coordinates.substringAfterLast(':') }
    for (folder in supplied.listFiles().orEmpty().filter { it.isDirectory }.flatMap { it.listFiles().orEmpty().toList() }) {
        val module = "${folder.parentFile.name}:${folder.name.substringBefore('@')}"
        val version = versions[module]
        if (version != null && folder.name != "${folder.name.substringBefore('@')}@$version") {
            problems +=
                "apps/android/licences/${folder.parentFile.name}/${folder.name} is for another version of $module, which the app has at $version. " +
                "Check that version's licences, then rename the folder (apps/android/licences/README.md)."
        }
    }
    if (problems.isNotEmpty()) throw GradleException(problems.joinToString("\n", "The app's licence notices can't be written:\n"))
    return libraries
}

/** The licences [pom] declares, or else its nearest parent that declares any. */
private fun declaredLicences(
    pom: Pom,
    poms: Map<String, Pom>,
): List<DeclaredLicence> {
    var current = pom
    // A limit, in case parents ever went round in a circle.
    repeat(MAX_PARENTS) {
        if (current.licences.isNotEmpty()) return current.licences
        current = poms[current.parent ?: return emptyList()] ?: return emptyList()
    }
    return emptyList()
}

private const val MAX_PARENTS = 10

/** The texts apps/android/licences supplies for the library at [coordinates]. */
private fun suppliedTexts(
    supplied: File,
    coordinates: String,
): List<NoticeText> {
    val (group, module, version) = coordinates.split(':')
    val folder = supplied.resolve("$group/$module@$version")
    return folder.listFiles().orEmpty().filter { it.isFile }.sortedBy { it.name }.map {
        NoticeText("apps/android/licences/$group/$module@$version/${it.name}", it.readText())
    }
}

/**
 * The notices file: each library with its licences and their texts, then the code Google's libraries
 * bundle, with its texts, then [apache], the Apache License 2.0. Fails on a library without a licence,
 * with one this build doesn't know, or under one whose text it lacks.
 */
fun noticesText(
    libraries: List<Library>,
    apache: String,
): String {
    val problems = mutableListOf<String>()
    val apacheWords = normalName(apache)
    if ("apache license" !in apacheWords || "version 2.0" !in apacheWords) problems += "$APACHE_TEXT is not the Apache License 2.0"
    val atTheEnd = "The ${Licence.APACHE_2_0.title}, at the end of this file."

    fun textOrReference(text: String) = if (normalName(text) == apacheWords) atTheEnd else text.trimEnd()

    val bundled = linkedMapOf<String, BundledText>()
    val sections =
        libraries.sortedWith(compareBy({ it.coordinates.substringBefore(':') }, { it.coordinates.split(':')[1] })).map { library ->
            val licences = library.licences.map { it to identify(it) }
            if (licences.isEmpty()) problems += "${library.coordinates}: neither its POM nor its parents' declare a licence"
            for ((declared, licence) in licences) {
                if (licence == null) problems += "${library.coordinates}: a licence this build doesn't know, ${declared.name} (${declared.url})"
            }
            val known = licences.mapNotNull { it.second }.distinct()
            for (licence in known.filter { it.texts == Licence.Texts.OWN }) {
                if (library.texts.none { isTextOf(licence, it.text) }) {
                    problems += "${library.coordinates}: no copy of its ${licence.title}, with its copyright lines"
                }
            }
            for (text in library.bundled) {
                bundled.getOrPut(normalName(text.text)) { BundledText(text.text) }.apply {
                    names += text.source
                    holders += display(library.coordinates)
                }
            }
            buildList {
                add("${display(library.coordinates)} (${known.joinToString { it.title }})")
                listOfNotNull(library.name, library.url).takeIf { it.isNotEmpty() }?.let { add(it.joinToString(": ")) }
                for (text in library.texts) add("--- ${text.source}\n\n${textOrReference(text.text)}")
                for ((declared, licence) in licences.filter { it.second?.texts == Licence.Texts.TERMS }) {
                    add("--- ${licence?.title}: ${declared.url}")
                }
                if (Licence.APACHE_2_0 in known && library.texts.none { normalName(it.text).contains("apache license") }) add("--- $atTheEnd")
                if (library.bundled.isNotEmpty()) add("--- The code it bundles: under \"$BUNDLED_HEADING\", below.")
            }.joinToString("\n\n")
        }
    if (problems.isNotEmpty()) {
        throw GradleException(problems.joinToString("\n", "The app's licence notices are incomplete (apps/android/licences/README.md):\n"))
    }
    val bundledSections =
        bundled.values.sortedBy { it.names.first().lowercase() }.map {
            "${it.names.joinToString()} (in ${it.holders.joinToString()})\n\n${textOrReference(it.text)}"
        }
    val heading = "MotoService CRM: the third-party software in the Android app, with the licence texts that go along with it."
    val ending = "${Licence.APACHE_2_0.title}\n\n${apache.trim('\n').trimEnd()}"
    val all = listOf(heading) + sections + (if (bundled.isEmpty()) emptyList() else listOf(BUNDLED_HEADING) + bundledSections) + ending
    return all.joinToString(RULE) + "\n"
}

private const val BUNDLED_HEADING = "The code that Google's libraries bundle"

/** `group:module:version` as the notices show it: `group:module version`. */
private fun display(coordinates: String) = "${coordinates.substringBeforeLast(':')} ${coordinates.substringAfterLast(':')}"

private val RULE = "\n\n${"=".repeat(78)}\n\n"

/** A text of Google's notices, with the names it goes by and the libraries that bundle it. */
private class BundledText(
    val text: String,
) {
    val names = linkedSetOf<String>()
    val holders = linkedSetOf<String>()
}
