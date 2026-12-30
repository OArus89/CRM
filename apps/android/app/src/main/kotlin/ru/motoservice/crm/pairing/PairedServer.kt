package ru.motoservice.crm.pairing

import android.content.Context
import androidx.core.content.edit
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

    fun load(): PairedServer? {
        val ca = preferences.getString(CA, null) ?: return null
        val hosts = preferences.getString(HOSTS, null)?.split('\n')?.filter { it.isNotEmpty() }
        val port = preferences.getInt(PORT, 0)
        if (hosts.isNullOrEmpty() || port == 0) return null
        return PairedServer(Base64.getDecoder().decode(ca), port, hosts)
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
    }
}
