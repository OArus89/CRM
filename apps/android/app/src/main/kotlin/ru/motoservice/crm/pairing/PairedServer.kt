package ru.motoservice.crm.pairing

import android.annotation.SuppressLint
import android.content.Context
import java.io.IOException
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

/** Keeps the paired server across restarts. Its calls block: make them off the main thread. */
interface ServerStore {
    fun load(): PairedServer?

    /**
     * Keeps [server] before it returns, so that pairing reports success only once it is kept.
     *
     * @throws IOException when it can't.
     */
    fun save(server: PairedServer)

    /** @throws IOException when it can't. */
    fun clear()
}

/**
 * The paired server in the app's private preferences. Nothing in it is secret: the CA certificate
 * is public. The device credential, which is, is sealed apart ([ru.motoservice.crm.account.DeviceSecrets]).
 */
class PairedServerStore(
    context: Context,
) : ServerStore {
    private val preferences = context.getSharedPreferences("paired_server", Context.MODE_PRIVATE)

    /**
     * The paired server, or null if there is none. A record the app can't read, half written or from
     * a format it doesn't know, is cleared: the phone then shows as unpaired and can pair again.
     */
    override fun load(): PairedServer? {
        val ca = preferences.getString(CA, null) ?: return null
        val server = readable(ca, preferences.getInt(PORT, 0), preferences.getString(HOSTS, null))
        if (server == null) {
            try {
                clear()
            } catch (ignored: IOException) {
                // Unreadable all the same: the next start clears it.
            }
        }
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

    override fun save(server: PairedServer) {
        val kept =
            preferences
                .edit()
                .putString(CA, Base64.getEncoder().encodeToString(server.caCertificateDer))
                .putInt(PORT, server.httpsPort)
                .putString(HOSTS, server.hosts.joinToString("\n"))
                .commit()
        if (!kept) throw IOException("The phone didn't keep the paired server")
    }

    // The KTX edit can't say whether the commit succeeded.
    @SuppressLint("UseKtx")
    override fun clear() {
        if (!preferences.edit().clear().commit()) throw IOException("The phone didn't forget the paired server")
    }

    private companion object {
        const val CA = "ca_certificate"
        const val PORT = "https_port"
        const val HOSTS = "hosts"
        const val MAX_PORT = 65_535
    }
}
