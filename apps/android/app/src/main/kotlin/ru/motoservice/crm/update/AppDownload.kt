package ru.motoservice.crm.update

import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okio.Buffer
import okio.ForwardingSink
import okio.HashingSink
import okio.Sink
import okio.sink
import ru.motoservice.crm.server.ServerConnection
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Where every server serves its app (architecture §8, Clients). Older apps know only this path,
 * so it never changes.
 */
const val APP_DOWNLOAD_PATH = "app/motoservice.apk"

/** No APK is this large: a body that is must be something else. */
const val MAX_APP_BYTES = 256L * 1024 * 1024

/**
 * Tens of megabytes may take longer than the pinned client allows a whole call, on a workshop's
 * weak Wi-Fi: a download ends only when the server stays silent this long.
 */
private const val DOWNLOAD_STALL_SECONDS = 30L

/** The download failed, but the server answered: trying another of its addresses won't help. */
sealed class AppDownloadException(
    message: String,
    cause: Throwable? = null,
) : Exception(message, cause)

/** The server answered [status], such as 404 once it offers no app, or 429 RATE_LIMITED. */
class AppUnavailableException(
    val status: Int,
) : AppDownloadException("HTTP $status")

/** The file isn't the one meta described: its SHA-256 differs, or it is far too large. */
class AppMismatchException(
    message: String,
) : AppDownloadException(message)

/** The phone couldn't keep the file, mostly for want of space: the server isn't to blame. */
class AppNotSavedException(
    cause: Throwable,
) : AppDownloadException("The phone could not keep the download", cause)

/**
 * Downloads the app [offer] names into [target], from the paired server over its pinned TLS,
 * trying its addresses in turn. [target] is left holding the file only when its SHA-256 matches the
 * offer's. [onProgress] gets the share done so far, from OkHttp's thread.
 */
suspend fun ServerConnection.downloadApp(
    offer: AppOffer,
    target: File,
    onProgress: (Float) -> Unit,
) = withHost { client, baseUrl ->
    client
        .newBuilder()
        .callTimeout(0, TimeUnit.SECONDS)
        .readTimeout(DOWNLOAD_STALL_SECONDS, TimeUnit.SECONDS)
        .build()
        .download(baseUrl.newBuilder().addPathSegments(APP_DOWNLOAD_PATH).build(), offer.sha256, target, onProgress = onProgress)
}

/**
 * Downloads [url] into [target], which then holds the file only if its SHA-256 is [sha256]. A
 * network failure stays an [IOException]; cancelling the coroutine cancels the call.
 */
internal suspend fun OkHttpClient.download(
    url: HttpUrl,
    sha256: String,
    target: File,
    maxBytes: Long = MAX_APP_BYTES,
    onProgress: (Float) -> Unit,
) {
    val call = newCall(Request.Builder().url(url).build())
    suspendCancellableCoroutine { continuation ->
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(
            object : Callback {
                override fun onFailure(
                    call: Call,
                    e: IOException,
                ) {
                    continuation.resumeWithException(e)
                }

                // Whatever breaks the download must reach the coroutine: thrown from here, it would
                // stop OkHttp's thread, and the app with it, and leave the coroutine waiting.
                @Suppress("TooGenericExceptionCaught")
                override fun onResponse(
                    call: Call,
                    response: Response,
                ) {
                    val failure =
                        try {
                            response.use { save(it, sha256, target, maxBytes, onProgress) }
                            null
                        } catch (error: IOException) {
                            error
                        } catch (error: AppDownloadException) {
                            error
                        } catch (error: RuntimeException) {
                            AppNotSavedException(error)
                        }
                    if (failure == null) {
                        continuation.resume(Unit)
                    } else {
                        target.delete()
                        continuation.resumeWithException(failure)
                    }
                }
            },
        )
    }
}

private fun save(
    response: Response,
    sha256: String,
    target: File,
    maxBytes: Long,
    onProgress: (Float) -> Unit,
) {
    if (!response.isSuccessful) throw AppUnavailableException(response.code)
    val actual = write(response.body, target, maxBytes, onProgress)
    if (actual != sha256) throw AppMismatchException("The download's SHA-256 is $actual, not $sha256")
}

/** Writes [body] into [target], and returns its SHA-256 in hex. */
private fun write(
    body: ResponseBody,
    target: File,
    maxBytes: Long,
    onProgress: (Float) -> Unit,
): String {
    val size = body.contentLength()
    val source = body.source()
    return HashingSink.sha256(phoneSink(target)).use { sink ->
        val buffer = Buffer()
        var done = 0L
        var shown = -1L
        while (true) {
            val read = source.read(buffer, CHUNK_BYTES)
            if (read == -1L) break
            done += read
            // Content-Length included: no reading on past what an APK could be.
            if (done > maxBytes || size > maxBytes) throw AppMismatchException("The download is larger than any APK")
            sink.write(buffer, read)
            // Once a percent, which is enough for a progress bar.
            if (size > 0 && done * PERCENT / size != shown) {
                shown = done * PERCENT / size
                onProgress(done.toFloat() / size)
            }
        }
        sink.hash.hex()
    }
}

/** Writes [target], telling the phone's failures, such as a full storage, from the network's. */
private fun phoneSink(target: File): Sink {
    target.parentFile?.mkdirs()
    val file =
        try {
            target.sink()
        } catch (error: IOException) {
            throw AppNotSavedException(error)
        }
    return object : ForwardingSink(file) {
        override fun write(
            source: Buffer,
            byteCount: Long,
        ) {
            try {
                super.write(source, byteCount)
            } catch (error: IOException) {
                throw AppNotSavedException(error)
            }
        }
    }
}

private const val CHUNK_BYTES = 64L * 1024
private const val PERCENT = 100
