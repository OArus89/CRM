package ru.motoservice.crm.pairing

import okhttp3.HttpUrl
import java.io.UnsupportedEncodingException
import java.net.URI
import java.net.URISyntaxException
import java.net.URLDecoder

/** What a pairing QR code tells the app (architecture §7.4). */
data class PairingLink(
    /** The SHA-256 of the workshop CA certificate (DER), as 64 lowercase hex digits. */
    val caFingerprint: String,
    val httpsPort: Int,
    /** Where the server may answer, the likeliest first. */
    val hosts: List<String>,
    /** The one-time pairing code, from the owner's screen. A QR code without one, as the bootstrap page had, pairs nothing. */
    val code: String?,
)

/** What a scanned code turned out to be, when the app expected a pairing QR code. */
sealed interface PairingCode {
    data class Valid(
        val link: PairingLink,
    ) : PairingCode

    /** A pairing code of a later format: this app must be updated to read it. */
    data class NewerFormat(
        val version: Int,
    ) : PairingCode

    /** Not a MotoService pairing code. */
    data object NotPairing : PairingCode

    companion object {
        /** The format this app reads. */
        const val FORMAT_VERSION = 1

        private const val MAX_PORT = 65_535
        private val SHA256_HEX = Regex("[0-9a-f]{64}")

        /** The characters of a DNS name, an IPv4 address or an IPv6 address: nothing that could change the URL. */
        private val HOST = Regex("[A-Za-z0-9.:-]{1,253}")

        /** A host the app can connect to: made of HOST's characters, and one OkHttp, which builds the URL, accepts. */
        fun usable(host: String): Boolean =
            HOST.matches(host) &&
                try {
                    HttpUrl.Builder().host(host)
                    true
                } catch (ignored: IllegalArgumentException) {
                    false
                }

        /**
         * Reads format 1: `http://<host>:<port>/#v=1&ca=<sha256>&p=<https port>&h=<host>…[&c=<code>]`.
         * The pairing data is in the fragment, which a browser never sends. Parameters the app
         * doesn't know are ignored, so the format can gain some.
         */
        fun parse(text: String): PairingCode {
            val fragment = fragmentOf(text.trim()) ?: return NotPairing
            val parameters = parameters(fragment) ?: return NotPairing

            fun first(name: String) = parameters.firstOrNull { it.first == name }?.second

            val version = first("v")?.toIntOrNull() ?: return NotPairing
            return when {
                version > FORMAT_VERSION -> NewerFormat(version)
                version < FORMAT_VERSION -> NotPairing
                else -> formatOne(parameters, ::first)
            }
        }

        private fun formatOne(
            parameters: List<Pair<String, String>>,
            first: (String) -> String?,
        ): PairingCode {
            val ca = first("ca")?.takeIf { SHA256_HEX.matches(it) }
            val port = first("p")?.toIntOrNull()?.takeIf { it in 1..MAX_PORT }
            val hosts = parameters.filter { it.first == "h" }.map { it.second }.filter { usable(it) }
            if (ca == null || port == null || hosts.isEmpty()) return NotPairing
            return Valid(PairingLink(caFingerprint = ca, httpsPort = port, hosts = hosts.distinct(), code = first("c")))
        }

        private fun fragmentOf(text: String): String? =
            try {
                val uri = URI(text)
                uri.rawFragment?.takeIf { uri.scheme.equals("http", ignoreCase = true) }
            } catch (ignored: URISyntaxException) {
                null
            }

        /** The fragment's parameters, decoded as a form (URLSearchParams wrote them). */
        private fun parameters(fragment: String): List<Pair<String, String>>? =
            try {
                fragment
                    .split('&')
                    .filter { it.isNotEmpty() }
                    .map { decode(it.substringBefore('=')) to decode(it.substringAfter('=', "")) }
            } catch (ignored: IllegalArgumentException) {
                // A broken % escape.
                null
            }

        // The charset name, not a Charset: URLDecoder takes one only from API 33.
        private fun decode(value: String): String =
            try {
                URLDecoder.decode(value, "UTF-8")
            } catch (impossible: UnsupportedEncodingException) {
                throw IllegalStateException("Every JVM has UTF-8", impossible)
            }
    }
}
