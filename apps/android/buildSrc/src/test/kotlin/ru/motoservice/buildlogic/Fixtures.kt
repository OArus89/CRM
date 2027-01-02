package ru.motoservice.buildlogic

import java.io.ByteArrayOutputStream
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** A ZIP of [entries], by name, such as an AAR or a JAR. */
fun zip(entries: Map<String, ByteArray>): ByteArray {
    val bytes = ByteArrayOutputStream()
    ZipOutputStream(bytes).use { zip ->
        for ((name, content) in entries) {
            zip.putNextEntry(ZipEntry(name))
            zip.write(content)
            zip.closeEntry()
        }
    }
    return bytes.toByteArray()
}

fun File.withBytes(bytes: ByteArray): File = apply { writeBytes(bytes) }

/** Google's notices for [texts], by name, as a third_party_licenses.json and .txt, in that order. */
fun googleNoticeFiles(texts: Map<String, String>): Pair<ByteArray, ByteArray> {
    val all = ByteArrayOutputStream()
    val index =
        texts.entries.joinToString(", ", "{", "}") { (name, text) ->
            val bytes = text.toByteArray()
            val start = all.size()
            all.write(bytes)
            all.write("\n\n".toByteArray())
            "\"$name\": {\"length\": ${bytes.size}, \"start\": $start}"
        }
    return index.toByteArray() to all.toByteArray()
}

const val MIT_TEXT =
    "Copyright 2021 Example Authors\n\nPermission is hereby granted, free of charge, to any person obtaining a copy " +
        "of this software, to deal in the Software without restriction."

const val APACHE_TEXT_FIXTURE = "\n        Apache License\n   Version 2.0, January 2004\n\nTERMS AND CONDITIONS\n"
