package ru.motoservice.crm.api

import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationStrategy
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Sends the requests of the generated client, [ru.motoservice.crm.api.generated.MotoServiceApi],
 * as JSON over [client], which trusts only the workshop CA (architecture §13).
 *
 * - Every request carries [headers], such as the device credential and the session token, and an
 *   operation may add its own, such as an Idempotency-Key. A null value is left out.
 * - An answer other than 2xx becomes an [ApiException]. A network failure stays an [IOException],
 *   so the UI never takes it for a saved change.
 * - Properties the app doesn't know are ignored, so a newer server can add some.
 * - Cancelling the coroutine cancels the HTTP call.
 */
class ApiTransport(
    private val client: OkHttpClient,
    private val baseUrl: HttpUrl,
    private val headers: Map<String, String> = emptyMap(),
) {
    // A required nullable property is always written, its null included; an optional one, which
    // defaults to null, only when it has a value (encodeDefaults stays false).
    private val json = Json { ignoreUnknownKeys = true }

    // The generated client names every argument, and most have defaults: an object around them
    // would say no more.
    @Suppress("LongParameterList")
    suspend fun <R> call(
        method: String,
        path: List<String>,
        query: List<Pair<String, String?>> = emptyList(),
        requestHeaders: List<Pair<String, String?>> = emptyList(),
        body: ApiBody<*>? = null,
        response: DeserializationStrategy<R>,
    ): R = decode(execute(method, path, query, requestHeaders, body), response)

    suspend fun send(
        method: String,
        path: List<String>,
        query: List<Pair<String, String?>> = emptyList(),
        requestHeaders: List<Pair<String, String?>> = emptyList(),
        body: ApiBody<*>? = null,
    ) {
        execute(method, path, query, requestHeaders, body)
    }

    private fun <R> decode(
        text: String,
        strategy: DeserializationStrategy<R>,
    ): R =
        try {
            json.decodeFromString(strategy, text)
        } catch (error: IllegalArgumentException) {
            // SerializationException is one: the body isn't the JSON the contract describes.
            throw ApiException(
                status = HTTP_OK,
                code = ApiException.INTERNAL,
                message = "The server's answer doesn't match the API",
                cause = error,
            )
        }

    private suspend fun execute(
        method: String,
        path: List<String>,
        query: List<Pair<String, String?>>,
        requestHeaders: List<Pair<String, String?>>,
        body: ApiBody<*>?,
    ): String {
        val url =
            baseUrl
                .newBuilder()
                .apply {
                    path.forEach(::addPathSegment)
                    query.forEach { (name, value) -> if (value != null) addQueryParameter(name, value) }
                }.build()
        val request =
            Request
                .Builder()
                .url(url)
                .header("Accept", "application/json")
                .apply { headers.forEach { (name, value) -> header(name, value) } }
                .apply { requestHeaders.forEach { (name, value) -> if (value != null) header(name, value) } }
                .method(method, body?.let { it.encode(json).toRequestBody(JSON) } ?: emptyBodyFor(method))
                .build()
        val reply = client.newCall(request).await()
        if (reply.status !in HTTP_OK until HTTP_MULTIPLE_CHOICES) throw errorOf(reply)
        return reply.text
    }

    private fun errorOf(reply: Reply): ApiException {
        val error =
            try {
                json.decodeFromString(ErrorBody.serializer(), reply.text).error
            } catch (ignored: IllegalArgumentException) {
                // Not an API error, such as a proxy's HTML page: the status says enough.
                null
            }
        return ApiException(
            status = reply.status,
            code = error?.code ?: ApiException.INTERNAL,
            message = error?.message ?: "HTTP ${reply.status}",
            // Seconds, as the server sends it; never an HTTP date.
            retryAfterSeconds = reply.retryAfter?.toLongOrNull()?.takeIf { it >= 0 },
        )
    }

    private class Reply(
        val status: Int,
        val text: String,
        val retryAfter: String?,
    )

    /** The contract's `Error` response, which never changes shape: only codes are added. */
    @Serializable
    private class ErrorBody(
        val error: Detail,
    ) {
        @Serializable
        class Detail(
            val code: String,
            val message: String,
        )
    }

    private companion object {
        val JSON = "application/json; charset=utf-8".toMediaType()
        val BODY_METHODS = setOf("POST", "PUT", "PATCH")
        const val HTTP_OK = 200
        const val HTTP_MULTIPLE_CHOICES = 300

        /**
         * OkHttp refuses a POST, PUT or PATCH without a body, so such a request gets an empty one, with
         * no content type: an empty body labelled JSON is no JSON, and the server would refuse it.
         */
        fun emptyBodyFor(method: String): RequestBody? = if (method in BODY_METHODS) ByteArray(0).toRequestBody(null) else null

        /** Runs the call on OkHttp's threads, reading the whole body there; cancelling cancels it. */
        suspend fun Call.await(): Reply =
            suspendCancellableCoroutine { continuation ->
                continuation.invokeOnCancellation { cancel() }
                enqueue(
                    object : Callback {
                        override fun onFailure(
                            call: Call,
                            e: IOException,
                        ) {
                            continuation.resumeWithException(e)
                        }

                        override fun onResponse(
                            call: Call,
                            response: Response,
                        ) {
                            try {
                                val reply = response.use { Reply(it.code, it.body.string(), it.header("Retry-After")) }
                                continuation.resume(reply)
                            } catch (e: IOException) {
                                continuation.resumeWithException(e)
                            }
                        }
                    },
                )
            }
    }
}

/** A request body, and how to write it as JSON. */
class ApiBody<B>(
    private val value: B,
    private val serializer: SerializationStrategy<B>,
) {
    internal fun encode(json: Json): String = json.encodeToString(serializer, value)
}

/**
 * The server answered [status] with the API error [code], one of the contract's error codes such
 * as UNAUTHENTICATED. A code the app doesn't know means the same as [INTERNAL]. [retryAfterSeconds]
 * is how long to wait before trying again, when the server said, as it does with RATE_LIMITED.
 */
class ApiException(
    val status: Int,
    val code: String,
    message: String,
    cause: Throwable? = null,
    val retryAfterSeconds: Long? = null,
) : Exception(message, cause) {
    companion object {
        const val INTERNAL = "INTERNAL"
        const val DEVICE_NOT_PAIRED = "DEVICE_NOT_PAIRED"
        const val UNAUTHENTICATED = "UNAUTHENTICATED"
        const val PASSWORD_CHANGE_REQUIRED = "PASSWORD_CHANGE_REQUIRED"
        const val FORBIDDEN = "FORBIDDEN"
        const val INVALID_CREDENTIALS = "INVALID_CREDENTIALS"
        const val INVALID_PAIRING_CODE = "INVALID_PAIRING_CODE"
        const val WRONG_DEVICE_KIND = "WRONG_DEVICE_KIND"
        const val RATE_LIMITED = "RATE_LIMITED"
        const val SAFE_MODE = "SAFE_MODE"
    }
}
