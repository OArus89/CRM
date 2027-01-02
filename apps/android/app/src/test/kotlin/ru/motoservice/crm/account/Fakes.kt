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
import java.security.InvalidKeyException
import java.security.ProviderException
import javax.crypto.AEADBadTagException

/**
 * Seals by reversing the bytes behind the slot's name and the key's number: no secret at all, but
 * what it seals doesn't read as typed, and opens only for its slot, and only until the key is
 * deleted, as the Keystore's. [lostKey] makes it fail as a Keystore that lost its key; [sealFailure],
 * as one that refuses to seal; [failingOnce], as one that fails for a moment; [brokenKey], as one
 * whose key no longer works.
 */
class FakeCipher : SecretCipher {
    var lostKey = false

    /** What sealing throws, if it fails. */
    var sealFailure: (() -> Exception)? = null

    /** The slots whose next open fails with [failure], as the Keystore does now and then; the one after works. */
    val failingOnce = mutableSetOf<String>()

    /** How the Keystore reports such a failure. */
    var failure: () -> Exception = { ProviderException("The Keystore is busy") }

    /** Sealing and opening fail, as with a key the Keystore can no longer use, until the key is deleted. */
    var brokenKey = false

    /** What deleting the key throws, if it fails. */
    var deleteFailure: (() -> Exception)? = null

    /** How many times the key was deleted. */
    var keyDeletions = 0

    /** Called as each open begins, with its slot: a test sees there what shows while the Keystore works. */
    var onOpen: (String) -> Unit = {}

    /** Called as each seal begins, with its slot: a test does there what happens meanwhile. */
    var onSeal: (String) -> Unit = {}

    // The key's number: deleting the key makes a new one, and what the old one sealed never opens.
    @Volatile
    private var key = 0

    override fun seal(
        plain: ByteArray,
        slot: String,
    ): ByteArray {
        onSeal(slot)
        sealFailure?.let { throw it() }
        if (brokenKey) throw InvalidKeyException("Keystore operation failed")
        return prefix(slot) + plain.reversedArray()
    }

    override fun open(
        sealed: ByteArray,
        slot: String,
    ): ByteArray {
        onOpen(slot)
        if (lostKey) throw LostKeyException("The key is gone")
        if (brokenKey) throw InvalidKeyException("Keystore operation failed")
        if (failingOnce.remove(slot)) throw failure()
        val prefix = prefix(slot)
        if (sealed.size < prefix.size || !sealed.copyOfRange(0, prefix.size).contentEquals(prefix)) {
            throw AEADBadTagException("Sealed for another slot, or with another key")
        }
        return sealed.copyOfRange(prefix.size, sealed.size).reversedArray()
    }

    override fun deleteKey() {
        deleteFailure?.let { throw it() }
        keyDeletions++
        key++
        // The next seal makes a new key, which works.
        brokenKey = false
    }

    private fun prefix(slot: String) = slot.toByteArray() + 0 + "$key".toByteArray() + 0
}

/** What the phone has yet to say, in memory. */
class MemoryNotices : NoticeStore {
    var notice: AccountNotice? = null

    override fun read(): AccountNotice? = notice

    override fun write(notice: AccountNotice?) {
        this.notice = notice
    }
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
