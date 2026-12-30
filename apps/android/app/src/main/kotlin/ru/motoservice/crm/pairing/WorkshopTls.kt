package ru.motoservice.crm.pairing

import android.annotation.SuppressLint
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

/**
 * TLS to the workshop server (architecture §7): the app trusts only the workshop CA it pinned when
 * pairing, never the system's CAs, and never sends cleartext. Host names are checked as usual,
 * against the names in the server certificate.
 */
object WorkshopTls {
    private const val CONNECT_TIMEOUT_SECONDS = 5L
    private const val CALL_TIMEOUT_SECONDS = 20L

    /** The SHA-256 of DER bytes, as lowercase hex: how a pairing QR code names the CA. */
    fun sha256Hex(der: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(der).joinToString("") { "%02x".format(it) }

    fun certificate(der: ByteArray): X509Certificate =
        CertificateFactory.getInstance("X.509").generateCertificate(der.inputStream()) as X509Certificate

    /** Trusts chains that lead to [ca] and to nothing else. */
    fun trusting(ca: X509Certificate): X509TrustManager {
        val anchors =
            KeyStore.getInstance(KeyStore.getDefaultType()).apply {
                load(null, null)
                setCertificateEntry("workshop-ca", ca)
            }
        val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        factory.init(anchors)
        return factory.trustManagers.filterIsInstance<X509TrustManager>().single()
    }

    /**
     * An HTTPS-only client that trusts what [trustManager] trusts. The timeouts suit a LAN: a host
     * that doesn't answer within seconds is not the one to wait for.
     */
    fun client(trustManager: X509TrustManager): OkHttpClient {
        val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trustManager), null) }
        return OkHttpClient
            .Builder()
            .sslSocketFactory(tls.socketFactory, trustManager)
            .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS))
            .connectTimeout(CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .callTimeout(CALL_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .build()
    }
}

/**
 * The first connection, while pairing: trusts a chain only if it holds a CA certificate whose
 * SHA-256 is the one the pairing QR code named, and the chain is valid up to that CA. That CA,
 * which the server sends after its own certificate, is then [ca], for the app to pin.
 *
 * Not a trust-all manager: it leaves the validation to the platform's, anchored at that CA.
 */
@SuppressLint("CustomX509TrustManager")
class FirstContactTrustManager(
    private val caFingerprint: String,
) : X509TrustManager {
    @Volatile
    var ca: X509Certificate? = null
        private set

    override fun checkServerTrusted(
        chain: Array<out X509Certificate>,
        authType: String,
    ) {
        val candidate =
            chain.firstOrNull { WorkshopTls.sha256Hex(it.encoded) == caFingerprint }
                ?: throw CertificateException("The server's certificate chain has no CA with the pairing code's fingerprint")
        WorkshopTls.trusting(candidate).checkServerTrusted(chain, authType)
        ca = candidate
    }

    override fun checkClientTrusted(
        chain: Array<out X509Certificate>,
        authType: String,
    ): Unit = throw CertificateException("The app authenticates no clients")

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}
