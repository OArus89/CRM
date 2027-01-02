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

/**
 * A licence file, named as packaging/notices.ts finds them for the server: LICENSE, LICENCE, COPYING
 * or COPYRIGHT, in the singular or the plural, with any ending.
 */
private val LICENCE_FILE = Regex("""^(?:licen[cs]es?|copying|copyright)(?:$|[-._])""", RegexOption.IGNORE_CASE)

/** A notice file: NOTICE, and those of the third-party code a library holds, such as THIRD-PARTY-NOTICES. */
private val NOTICE_FILE = Regex("""notice|third[-_]?party""", RegexOption.IGNORE_CASE)

/** A folder of licence texts, whatever their names. */
private val LICENCE_FOLDER = Regex("""(?:^|/)licen[cs]es/""", RegexOption.IGNORE_CASE)

/** Code, resources and data, which no licence text is in, whatever their names. */
private val NOT_TEXT =
    Regex("""\.(?:class|dex|so|kt|kts|java|kotlin_module|xml|json|proto|bin|tflite|png|jpe?g|gif|webp|svg|properties)$""", RegexOption.IGNORE_CASE)

private const val GOOGLE_INDEX = "third_party_licenses.json"
private const val GOOGLE_TEXTS = "third_party_licenses.txt"
private val GOOGLE_FILES = setOf(GOOGLE_INDEX, GOOGLE_TEXTS)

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
    // Google's texts without their index can't be split, so they go along whole.
    val loneGoogleTexts = files.keys.filter { it.substringAfterLast('/') == GOOGLE_TEXTS && it.removeSuffix(GOOGLE_TEXTS) + GOOGLE_INDEX !in files }
    val own = files.filterKeys { isText(it) || it in loneGoogleTexts }.map { (name, bytes) -> NoticeText(name, bytes.decodeToString()) }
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

/** Whether the file at [path] in an archive is one the notices take: a licence or notice file, or Google's notices. */
private fun wanted(path: String): Boolean = isText(path) || path.substringAfterLast('/') in GOOGLE_FILES

/** Whether the file at [path] in an archive is a licence or notice file. */
private fun isText(path: String): Boolean {
    val name = path.substringAfterLast('/')
    if (name in GOOGLE_FILES || NOT_TEXT.containsMatchIn(name)) return false
    return LICENCE_FILE.containsMatchIn(name) || NOTICE_FILE.containsMatchIn(name) || LICENCE_FOLDER.containsMatchIn(path)
}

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
