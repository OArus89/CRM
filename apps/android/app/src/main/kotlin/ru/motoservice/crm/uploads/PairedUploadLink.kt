package ru.motoservice.crm.uploads

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import kotlinx.serialization.json.JsonElement
import okhttp3.OkHttpClient
import ru.motoservice.crm.api.ApiBody
import ru.motoservice.crm.api.ApiTransport
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.pairing.ServerStore
import ru.motoservice.crm.pairing.WorkshopTls
import ru.motoservice.crm.server.ServerApi
import ru.motoservice.crm.server.ServerConnection
import javax.net.ssl.X509TrustManager

/**
 * The phone's network and the server it is paired with, as the upload queue sees them: the server
 * [servers] keeps, over TLS that trusts only its pinned CA, with a connection kept while it stays.
 */
class PairedUploadLink(
    context: Context,
    private val servers: ServerStore,
    private val clientFor: (X509TrustManager) -> OkHttpClient = WorkshopTls::client,
) : UploadLink {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private var current: Pair<PairedServer, UploadServer>? = null

    override fun online(): Boolean = connectivity?.activeNetwork != null

    @Synchronized
    override fun server(): UploadServer? {
        val server = servers.load()
        val kept = current?.takeIf { (pinned, _) -> server != null && pinned.isSame(server) }?.second
        val link = kept ?: server?.let { ConnectionUploadServer(ServerConnection(it, clientFor)) }
        current = if (server != null && link != null) server to link else null
        return link
    }

    /**
     * Calls [onAvailable] each time the phone has a network again, or another, for as long as the
     * process lives; once at once when it has one. Where the phone refuses to say, the queue goes by
     * WorkManager alone.
     */
    fun watch(onAvailable: () -> Unit) {
        val callback =
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = onAvailable()
            }
        try {
            connectivity?.registerDefaultNetworkCallback(callback)
        } catch (ignored: SecurityException) {
            // Some Android 11 builds refuse it, the permission granted or not.
        }
    }

    private fun PairedServer.isSame(other: PairedServer): Boolean =
        httpsPort == other.httpsPort && hosts.toSet() == other.hosts.toSet() && caCertificateDer.contentEquals(other.caCertificateDer)
}

/**
 * The paired server reached through [connection]: each of its hosts in turn, until one answers. A
 * request whose answer was lost may so reach it twice, and its Idempotency-Key has it posted once.
 */
class ConnectionUploadServer(
    private val connection: ServerConnection,
) : UploadServer,
    ServerApi by connection {
    override suspend fun send(
        headers: Map<String, String>,
        request: QueuedRequest,
    ) = connection.withHost { client, baseUrl ->
        ApiTransport(client, baseUrl, headers).send(
            method = request.method,
            path = request.path,
            requestHeaders = listOf(IDEMPOTENCY_KEY to request.idempotencyKey),
            body = request.body?.let { ApiBody(it, JsonElement.serializer()) },
        )
    }

    private companion object {
        const val IDEMPOTENCY_KEY = "Idempotency-Key"
    }
}
