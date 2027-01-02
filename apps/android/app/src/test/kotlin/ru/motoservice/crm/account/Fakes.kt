package ru.motoservice.crm.account

import kotlinx.coroutines.CompletableDeferred
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import ru.motoservice.crm.api.ApiException
import ru.motoservice.crm.api.ApiTransport
import ru.motoservice.crm.api.generated.MotoServiceApi
import ru.motoservice.crm.pairing.PairedServer
import ru.motoservice.crm.pairing.ServerStore
import ru.motoservice.crm.server.ServerApi
import java.io.IOException
import java.security.ProviderException
import javax.crypto.AEADBadTagException

/**
 * Seals by reversing the bytes behind the slot's name: no secret at all, but what it seals doesn't
 * read as typed, and opens only for its slot. [lostKey] makes it fail as a Keystore that lost its
 * key; [refusing], as one that refuses to seal; [failingOnce], as one that fails for a moment.
 */
class FakeCipher : SecretCipher {
    var lostKey = false
    var refusing = false

    /** The slots whose next open fails with [failure], as the Keystore does now and then; the one after works. */
    val failingOnce = mutableSetOf<String>()

    /** How the Keystore reports such a failure. */
    var failure: () -> Exception = { ProviderException("The Keystore is busy") }

    override fun seal(
        plain: ByteArray,
        slot: String,
    ): ByteArray {
        if (refusing) throw ProviderException("The Keystore is busy")
        return prefix(slot) + plain.reversedArray()
    }

    override fun open(
        sealed: ByteArray,
        slot: String,
    ): ByteArray {
        if (lostKey) throw LostKeyException("The key is gone")
        if (failingOnce.remove(slot)) throw failure()
        val prefix = prefix(slot)
        if (sealed.size < prefix.size || !sealed.copyOfRange(0, prefix.size).contentEquals(prefix)) {
            throw AEADBadTagException("Sealed for another slot")
        }
        return sealed.copyOfRange(prefix.size, sealed.size).reversedArray()
    }

    private fun prefix(slot: String) = slot.toByteArray() + 0
}

/** Slots in memory; [failing] makes them fail as a full disk. */
class MemorySlots : SecretSlots {
    val values = mutableMapOf<String, String>()
    var failing = false

    override fun read(slot: String): String? = values[slot]

    override fun write(
        slot: String,
        value: String?,
    ) {
        if (failing) throw IOException("The disk is full")
        if (value == null) values.remove(slot) else values[slot] = value
    }

    override fun clear() {
        if (failing) throw IOException("The disk is full")
        values.clear()
    }
}

/** The paired server in memory; [failing] makes it fail as a full disk. */
class MemoryServers : ServerStore {
    var server: PairedServer? = null
    var failing = false

    override fun load(): PairedServer? = server

    override fun save(server: PairedServer) {
        if (failing) throw IOException("The disk is full")
        this.server = server
    }

    override fun clear() {
        if (failing) throw IOException("The disk is full")
        server = null
    }
}

/** The API of [mock], over plain HTTP: what the account sends and how it reads the answers, without TLS. */
class MockServer(
    private val mock: MockWebServer,
) : ServerApi {
    override suspend fun <T> call(
        headers: Map<String, String>,
        request: suspend (MotoServiceApi) -> T,
    ): T = request(MotoServiceApi(ApiTransport(OkHttpClient(), mock.url("/"), headers)))
}

/** A server no host of which answers. */
object UnreachableServer : ServerApi {
    override suspend fun <T> call(
        headers: Map<String, String>,
        request: suspend (MotoServiceApi) -> T,
    ): T = throw IOException("No host answered")
}

/** A server that holds a request until the test says how it was refused: an answer that comes late. */
class HeldServer : ServerApi {
    val refusal = CompletableDeferred<ApiException>()
    val sent = CompletableDeferred<Map<String, String>>()

    override suspend fun <T> call(
        headers: Map<String, String>,
        request: suspend (MotoServiceApi) -> T,
    ): T {
        sent.complete(headers)
        throw refusal.await()
    }
}
