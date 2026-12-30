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
 * - An answer other than 2xx becomes an [ApiException]. A network failure stays an [IOException],
 *   so the UI never takes it for a saved change.
 * - Properties the app doesn't know are ignored, so a newer server can add some.
 * - Cancelling the coroutine cancels the HTTP call.
 */
class ApiTransport(
    private val client: OkHttpClient,
    private val baseUrl: HttpUrl,
) {
    // A required nullable property is always written, its null included; an optional one, which
    // defaults to null, only when it has a value (encodeDefaults stays false).
    private val json = Json { ignoreUnknownKeys = true }

    suspend fun <R> call(
        method: String,
        path: List<String>,
        query: List<Pair<String, String?>> = emptyList(),
        body: ApiBody<*>? = null,
        response: DeserializationStrategy<R>,
    ): R = decode(execute(method, path, query, body), response)

    suspend fun send(
        method: String,
        path: List<String>,
        query: List<Pair<String, String?>> = emptyList(),
        body: ApiBody<*>? = null,
    ) {
        execute(method, path, query, body)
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
        )
    }

    private class Reply(
        val status: Int,
        val text: String,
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
                                val reply = response.use { Reply(it.code, it.body.string()) }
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
 * as UNAUTHENTICATED. A code the app doesn't know means the same as [INTERNAL].
 */
class ApiException(
    val status: Int,
    val code: String,
    message: String,
    cause: Throwable? = null,
) : Exception(message, cause) {
    companion object {
        const val INTERNAL = "INTERNAL"
        const val DEVICE_NOT_PAIRED = "DEVICE_NOT_PAIRED"
        const val UNAUTHENTICATED = "UNAUTHENTICATED"
    }
}
