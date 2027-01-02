package ru.motoservice.crm.uploads

import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption

/**
 * The upload queue's file in [directory] (architecture §13), written whole for each change: to a file
 * beside it first, synced, which then takes its place, and the directory is synced too. So the file
 * holds the queue as it was before a change or after it, even when the phone loses power.
 *
 * No record in it is ever dropped unseen:
 * - a file of an older format is upgraded as it is read ([QUEUE_UPGRADES]);
 * - one of a newer format, as after the app was downgraded, is refused ([NewerQueueException]) and
 *   left as it is, for the newer app;
 * - one that isn't a queue any version of the app wrote is set aside, under another name, and the
 *   queue starts empty.
 *
 * Only unpairing the phone deletes them all ([erase]).
 */
internal class QueueDisk(
    private val directory: File,
) {
    private val file = File(directory, FILE)
    private val next = File(directory, "$FILE.next")
    private val aside = File(directory, "$FILE.unreadable")

    /**
     * The queue as the file holds it.
     *
     * @throws IOException when the phone can't read it, or a newer app wrote it ([NewerQueueException]).
     */
    fun read(): QueueFile {
        if (!file.isFile) return QueueFile()
        return decodeQueue(file.readText(Charsets.UTF_8)) ?: setAside()
    }

    /**
     * Keeps [queue] in the file, or deletes the file for an empty queue.
     *
     * @throws IOException when the phone can't: the file stays as it was.
     */
    fun write(queue: QueueFile) {
        if (queue.items.isEmpty() && queue.owners.isEmpty()) return delete(file)
        if (!directory.isDirectory && !directory.mkdirs()) throw IOException("The phone couldn't make a place for the upload queue")
        FileOutputStream(next).use { out ->
            out.write(queueJson.encodeToString(QueueFile.serializer(), queue).toByteArray(Charsets.UTF_8))
            out.fd.sync()
        }
        // A rename within a directory: the file is the old queue or the new one, never half of either.
        Files.move(next.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE)
        syncDirectory()
    }

    /**
     * Deletes the queue, and what was set aside of an unreadable one.
     *
     * @throws IOException when the phone can't.
     */
    fun erase() {
        delete(aside)
        delete(file)
    }

    /** Deletes [deleted], and what was being written in its place. */
    private fun delete(deleted: File) {
        next.delete()
        if (deleted.exists() && !deleted.delete()) throw IOException("The phone couldn't delete ${deleted.name}")
    }

    /** Keeps the file that isn't a queue under another name, and starts an empty queue. */
    private fun setAside(): QueueFile {
        Files.move(file.toPath(), aside.toPath(), StandardCopyOption.REPLACE_EXISTING)
        return QueueFile()
    }

    /** Has the rename reach the disk too, where the file system lets a directory be synced: nothing is lost where it doesn't. */
    private fun syncDirectory() {
        try {
            FileChannel.open(directory.toPath(), StandardOpenOption.READ).use { it.force(true) }
        } catch (ignored: IOException) {
            // Windows, where the JVM tests run, opens no directory.
        } catch (ignored: UnsupportedOperationException) {
            // A file system without it.
        }
    }

    private companion object {
        const val FILE = "queue.json"
    }
}

/** A queue a newer app wrote than this one: it stays as it is, and nothing changes it but unpairing the phone. */
class NewerQueueException(
    format: Int,
) : IOException("A newer app wrote the upload queue, in format $format; this one reads up to ${QueueFile.FORMAT}")

/**
 * What the queue's file of each older format needs to read as the next format: format 1 is the
 * first, so none yet. A change of format adds one, which a test reads a file of that format with.
 */
internal val QUEUE_UPGRADES: Map<Int, (JsonObject) -> JsonObject> = emptyMap()

/**
 * The queue in [text], upgraded from the format it was written in to [current] by [upgrades]; null
 * when it isn't a queue that any version of the app wrote.
 *
 * @throws NewerQueueException when a newer app wrote it.
 */
internal fun decodeQueue(
    text: String,
    upgrades: Map<Int, (JsonObject) -> JsonObject> = QUEUE_UPGRADES,
    current: Int = QueueFile.FORMAT,
): QueueFile? {
    val tree = jsonObjectOf(text) ?: return null
    // Written with every format since the first, which read as the first without it.
    val written = if ("format" in tree) (tree["format"] as? JsonPrimitive)?.intOrNull ?: return null else 1
    if (written > current) throw NewerQueueException(written)
    var upgraded = tree.takeIf { written >= 1 }
    for (format in written until current) upgraded = upgraded?.let { upgrade(it, upgrades[format]) }
    return upgraded?.let { queueOf(JsonObject(it + ("format" to JsonPrimitive(current)))) }
}

/** [tree] upgraded by [step]; null without one, or when it isn't what its format says. */
@Suppress("TooGenericExceptionCaught")
private fun upgrade(
    tree: JsonObject,
    step: ((JsonObject) -> JsonObject)?,
): JsonObject? =
    try {
        step?.invoke(tree)
    } catch (ignored: RuntimeException) {
        // Such as a field the format had that is missing.
        null
    }

private fun jsonObjectOf(text: String): JsonObject? =
    try {
        queueJson.parseToJsonElement(text) as? JsonObject
    } catch (ignored: SerializationException) {
        null
    }

private fun queueOf(tree: JsonObject): QueueFile? =
    try {
        queueJson.decodeFromJsonElement(QueueFile.serializer(), tree)
    } catch (ignored: IllegalArgumentException) {
        // A SerializationException too: not the queue its format says.
        null
    }

private val queueJson =
    Json {
        ignoreUnknownKeys = true
        // The format above all, so that a newer app's file is never taken for this one's.
        encodeDefaults = true
    }
