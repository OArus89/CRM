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
 * with the same file or another. Fails on an artifact that isn't a Maven module's or has no POM.
 *
 * When the variant [ships], also fails on a supplied folder that names no library of [artifacts],
 * since its texts would go nowhere without a word. Another variant may have other libraries, or
 * other versions of them, so it takes the folders that match and no more.
 */
fun libraries(
    artifacts: List<Pair<String, File>>,
    poms: Map<String, Pom>,
    supplied: File,
    ships: Boolean,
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
    if (ships) problems += suppliedProblems(supplied, artifacts.map { it.first }.toSet())
    if (problems.isNotEmpty()) throw GradleException(problems.joinToString("\n", "The app's licence notices can't be written:\n"))
    return libraries
}

/**
 * What is wrong with the folders of [supplied]: each must be `<group>/<module>@<version>`, for a
 * library at one of [coordinates].
 */
private fun suppliedProblems(
    supplied: File,
    coordinates: Set<String>,
): List<String> {
    val versions = coordinates.groupBy({ it.substringBeforeLast(':') }, { it.substringAfterLast(':') })
    // In order of name, so that the message is the same on every file system.
    return supplied.listFiles().orEmpty().filter { it.isDirectory }.sortedBy { it.name }.flatMap { group ->
        group.listFiles().orEmpty().sortedBy { it.name }.mapNotNull { folder ->
            val path = "apps/android/licences/${group.name}/${folder.name}"
            val module = "${group.name}:${folder.name.substringBefore('@')}"
            val version = folder.name.substringAfter('@', "")
            val others = versions[module]
            when {
                !folder.isDirectory || version.isEmpty() -> "$path is not a folder named <group>/<module>@<version>"
                "$module:$version" in coordinates -> null
                others != null ->
                    "$path is for $version, and the app has $module at ${others.joinToString()}. " +
                        "Check that version's licences, then rename the folder (apps/android/licences/README.md)."
                else -> {
                    // A Kotlin Multiplatform library's artifact has a module of its own, such as okhttp-android.
                    val artifacts = coordinates.filter { it.startsWith("$module-") }.map { it.substringBeforeLast(':').replace(':', '/') }
                    "$path names no library of the app" + if (artifacts.isEmpty()) "" else ", whose artifacts are ${artifacts.joinToString()}"
                }
            }
        }
    }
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
 * or with one this build doesn't know. When the variant [ships], also fails on a library under a
 * licence whose text it lacks: in another variant, that library may be at a version no supplied
 * folder names (see [libraries]).
 */
fun noticesText(
    libraries: List<Library>,
    apache: String,
    ships: Boolean,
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
                if (ships && library.texts.none { isTextOf(licence, it.text) }) {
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
                for ((declared, licence) in licences) {
                    if (licence != null && licence.texts == Licence.Texts.TERMS) add("--- ${licence.title}: ${declared.url ?: licence.address}")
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
