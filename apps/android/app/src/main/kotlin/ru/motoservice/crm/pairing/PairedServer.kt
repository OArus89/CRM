package ru.motoservice.crm.pairing

import android.content.Context
import androidx.core.content.edit
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64

/** The workshop server this phone is paired with: its pinned CA and where it answers. */
class PairedServer(
    caCertificateDer: ByteArray,
    val httpsPort: Int,
    /** The host that answered last comes first. */
    val hosts: List<String>,
) {
    private val der = caCertificateDer.copyOf()

    val caCertificateDer: ByteArray get() = der.copyOf()

    val caCertificate: X509Certificate by lazy { WorkshopTls.certificate(der) }

    /** The same server, with [host] tried first. */
    fun preferring(host: String): PairedServer = PairedServer(der, httpsPort, listOf(host) + (hosts - host))
}

/**
 * Keeps the paired server across restarts. Nothing in it is secret: the CA certificate is public,
 * and the device credential, which is, comes with devices (R0) and goes in the Android Keystore.
 */
class PairedServerStore(
    context: Context,
) {
    private val preferences = context.getSharedPreferences("paired_server", Context.MODE_PRIVATE)

    /**
     * The paired server, or null if there is none. A record the app can't read, half written or from
     * a format it doesn't know, is cleared: the phone then shows as unpaired and can pair again.
     */
    fun load(): PairedServer? {
        val ca = preferences.getString(CA, null) ?: return null
        val server = readable(ca, preferences.getInt(PORT, 0), preferences.getString(HOSTS, null))
        if (server == null) clear()
        return server
    }

    private fun readable(
        ca: String,
        port: Int,
        hosts: String?,
    ): PairedServer? {
        val usable = hosts?.split('\n')?.filter { PairingCode.usable(it) }
        if (usable.isNullOrEmpty() || port !in 1..MAX_PORT) return null
        return try {
            val der = Base64.getDecoder().decode(ca)
            WorkshopTls.certificate(der)
            PairedServer(der, port, usable)
        } catch (ignored: IllegalArgumentException) {
            null
        } catch (ignored: CertificateException) {
            null
        }
    }

    /** Writes [server] before it returns, so pairing reports success only once it is kept. */
    fun save(server: PairedServer) {
        preferences.edit(commit = true) {
            putString(CA, Base64.getEncoder().encodeToString(server.caCertificateDer))
            putInt(PORT, server.httpsPort)
            putString(HOSTS, server.hosts.joinToString("\n"))
        }
    }

    fun clear() {
        preferences.edit(commit = true) { clear() }
    }

    private companion object {
        const val CA = "ca_certificate"
        const val PORT = "https_port"
        const val HOSTS = "hosts"
        const val MAX_PORT = 65_535
    }
}
