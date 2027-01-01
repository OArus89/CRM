package ru.motoservice.buildlogic

import groovy.json.JsonSlurper
import java.io.File
import java.io.InputStream
import java.util.zip.ZipFile
import java.util.zip.ZipInputStream

/** A text that goes along with a library: where it comes from, and what it says. */
data class NoticeText(
    val source: String,
    val text: String,
)

/** What a library's AAR or JAR holds for the notices. */
data class ArchiveTexts(
    /** Its licence and notice files. */
    val own: List<NoticeText>,
    /**
     * Google's notices for the code it bundles: each entry of a third_party_licenses.txt, named as
     * the third_party_licenses.json beside it names it.
     */
    val bundled: List<NoticeText>,
)

/** A licence or notice file: LICENSE, LICENCE, NOTICE or COPYING, with any ending, in any folder. */
private val TEXT_FILE = Regex("""(?:^|/)(?:licen[cs]e|notice|copying)(?:[-._][^/]*)?$""", RegexOption.IGNORE_CASE)

private const val GOOGLE_INDEX = "third_party_licenses.json"
private const val GOOGLE_TEXTS = "third_party_licenses.txt"

/** The texts in [archive], an AAR or a JAR, and in the JARs an AAR holds, such as its classes.jar. */
fun archiveTexts(archive: File): ArchiveTexts {
    val files = linkedMapOf<String, ByteArray>()
    ZipFile(archive).use { zip ->
        for (entry in zip.entries()) {
            if (entry.isDirectory) continue
            if (entry.name.endsWith(".jar")) {
                zip.getInputStream(entry).use { collect(it, "${entry.name}!/", files) }
            } else if (wanted(entry.name)) {
                files[entry.name] = zip.getInputStream(entry).use { it.readBytes() }
            }
        }
    }
    val own = files.filterKeys { TEXT_FILE.containsMatchIn(it) }.map { (name, bytes) -> NoticeText(name, bytes.decodeToString()) }
    val bundled =
        files.keys.filter { it.substringAfterLast('/') == GOOGLE_INDEX }.flatMap { index ->
            val folder = index.removeSuffix(GOOGLE_INDEX)
            val texts = files["$folder$GOOGLE_TEXTS"] ?: throw IllegalStateException("$archive has $index without $GOOGLE_TEXTS")
            googleNotices(files.getValue(index), texts, "$archive!/$folder")
        }
    return ArchiveTexts(own, bundled)
}

/**
 * The entries of Google's notices: [index] maps each name to where its text is in [texts], as a
 * start and a length in bytes.
 */
fun googleNotices(
    index: ByteArray,
    texts: ByteArray,
    where: String,
): List<NoticeText> {
    val entries = JsonSlurper().parse(index) as? Map<*, *> ?: throw IllegalStateException("$where$GOOGLE_INDEX is not a JSON object")
    return entries.map { (name, place) ->
        val start = ((place as? Map<*, *>)?.get("start") as? Number)?.toInt()
        val length = ((place as? Map<*, *>)?.get("length") as? Number)?.toInt()
        check(start != null && length != null && start >= 0 && length >= 0 && start.toLong() + length <= texts.size) {
            "$where$GOOGLE_INDEX places \"$name\" outside $GOOGLE_TEXTS"
        }
        NoticeText(name.toString(), texts.copyOfRange(start, start + length).decodeToString())
    }
}

private fun wanted(name: String): Boolean = TEXT_FILE.containsMatchIn(name) && !name.endsWith(".class") || name.substringAfterLast('/') in setOf(GOOGLE_INDEX, GOOGLE_TEXTS)

/** The files of a JAR inside an archive that [wanted] keeps, into [files], named with [prefix]. */
private fun collect(
    jar: InputStream,
    prefix: String,
    files: MutableMap<String, ByteArray>,
) {
    val zip = ZipInputStream(jar)
    while (true) {
        val entry = zip.nextEntry ?: break
        if (!entry.isDirectory && wanted(entry.name)) files["$prefix${entry.name}"] = zip.readBytes()
    }
}
