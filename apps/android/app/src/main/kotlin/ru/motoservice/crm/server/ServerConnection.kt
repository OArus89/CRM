package ru.motoservice.crm.server

import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import ru.motoservice.crm.api.ApiException
import ru.motoservice.crm.api.ApiTransport
import ru.motoservice.crm.api.generated.Meta
import ru.motoservice.crm.api.generated.MotoServiceApi
import ru.motoservice.crm.pairing.FirstContactTrustManager
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.pairing.PairingLink
import ru.motoservice.crm.pairing.WorkshopTls
import java.io.IOException
import java.security.cert.CertificateException
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.X509TrustManager

/** `https://<host>:<port>/`, with an IPv6 address in brackets. */
fun baseUrl(
    host: String,
    port: Int,
): HttpUrl =
    HttpUrl
        .Builder()
        .scheme("https")
        .host(host)
        .port(port)
        .build()

/** A server's API as the app's repositories use it: a [ServerConnection], or a fake in tests. */
interface ServerApi {
    /**
     * Runs [request] on the server's API, each request carrying [headers]. An [IOException] means
     * no host answered; an [ApiException], that the server refused.
     */
    suspend fun <T> call(
        headers: Map<String, String> = emptyMap(),
        request: suspend (MotoServiceApi) -> T,
    ): T
}

/**
 * The API of the paired server, over TLS that trusts only its pinned CA. A request goes to the
 * server's hosts in turn until one answers, and the one that did is tried first next time. A
 * request whose answer was lost can so reach the server twice: reads don't mind, and postings will
 * carry an idempotency key. Pairing and signing in carry none, so a repeat uses the pairing code up,
 * which then reads as refused, or leaves a session unused until it expires.
 */
class ServerConnection(
    server: PairedServer,
    clientFor: (X509TrustManager) -> OkHttpClient = WorkshopTls::client,
) : ServerApi {
    @Volatile
    var server: PairedServer = server
        private set

    private val client = clientFor(WorkshopTls.trusting(server.caCertificate))

    /** Runs [request] on the API of the first host that answers, as [withHost] does. */
    override suspend fun <T> call(
        headers: Map<String, String>,
        request: suspend (MotoServiceApi) -> T,
    ): T = withHost { client, baseUrl -> request(MotoServiceApi(ApiTransport(client, baseUrl, headers))) }

    /**
     * Runs [request] with the pinned client and the base URL of each host in turn, until one
     * answers: an [IOException] moves on to the next host. When none answers, the error is a refused
     * certificate if any host's was, since that may be another device on the server's old address.
     */
    suspend fun <T> withHost(request: suspend (client: OkHttpClient, baseUrl: HttpUrl) -> T): T {
        var failure: IOException? = null
        for (host in server.hosts) {
            try {
                val result = request(client, baseUrl(host, server.httpsPort))
                server = server.preferring(host)
                return result
            } catch (error: IOException) {
                if (failure == null || !isCertificateRefusal(failure)) failure = error
            }
        }
        throw failure ?: IOException("The paired server has no hosts")
    }
}

/** How pairing ended. */
sealed interface PairingResult {
    data class Paired(
        val server: PairedServer,
        val meta: Meta,
    ) : PairingResult

    /** Some host answered with a certificate that doesn't lead to the CA the code named. */
    data object WrongCertificate : PairingResult

    /** No host answered. */
    data object Unreachable : PairingResult

    /** The server, trusted, answered with an error. */
    data class ServerError(
        val error: ApiException,
    ) : PairingResult
}

/**
 * Pairs with the server a pairing QR code names (architecture §7.4): connects to its hosts in turn,
 * trusting only a chain that leads to the CA with the code's fingerprint, and reads
 * `GET /api/v1/meta`: the first contact, after which the phone pairs with the code
 * ([ru.motoservice.crm.account.Account.pair]).
 */
suspend fun pair(
    link: PairingLink,
    clientFor: (X509TrustManager) -> OkHttpClient = WorkshopTls::client,
): PairingResult {
    var failure: PairingResult = PairingResult.Unreachable
    for (host in link.hosts) {
        when (val result = firstContact(link, host, clientFor)) {
            is PairingResult.Paired, is PairingResult.ServerError -> return result
            PairingResult.WrongCertificate -> failure = result
            PairingResult.Unreachable -> Unit
        }
    }
    return failure
}

private suspend fun firstContact(
    link: PairingLink,
    host: String,
    clientFor: (X509TrustManager) -> OkHttpClient,
): PairingResult {
    // A client of its own, so the handshake is new and the trust manager sees this host's chain.
    val trust = FirstContactTrustManager(link.caFingerprint)
    return try {
        val meta = MotoServiceApi(ApiTransport(clientFor(trust), baseUrl(host, link.httpsPort))).getMeta()
        val ca = trust.ca ?: return PairingResult.WrongCertificate
        PairingResult.Paired(PairedServer(ca.encoded, link.httpsPort, link.hosts).preferring(host), meta)
    } catch (error: IOException) {
        if (isCertificateRefusal(error)) PairingResult.WrongCertificate else PairingResult.Unreachable
    } catch (error: ApiException) {
        PairingResult.ServerError(error)
    }
}

private const val MAX_CAUSES = 16

/**
 * Whether [error] means the server's certificate isn't the workshop's, or isn't this host's: a trust
 * manager refused the chain, or the name didn't match. Any other TLS failure, such as a connection
 * reset during the handshake, is a network failure.
 */
fun isCertificateRefusal(error: Throwable): Boolean =
    error is SSLPeerUnverifiedException ||
        generateSequence(error) { it.cause }.take(MAX_CAUSES).any { it is CertificateException }
