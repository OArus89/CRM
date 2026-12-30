package ru.motoservice.crm.pairing

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

class PairingCodeTest {
    @Serializable
    private class Fixture(
        val cases: List<Case>,
    )

    @Serializable
    private class Case(
        val name: String,
        val input: Input,
        val text: String,
    )

    @Serializable
    private class Input(
        val hosts: List<String>,
        val httpsPort: Int,
        val caFingerprint: String,
        val code: String? = null,
    )

    /** test-fixtures/pairing/format-1.json: what the server writes, checked by its own tests. */
    private val format1: List<Case> =
        Json { ignoreUnknownKeys = true }
            .decodeFromString(
                Fixture.serializer(),
                checkNotNull(javaClass.classLoader?.getResource("pairing/format-1.json")).readText(),
            ).cases

    private val fingerprint = "08fee118c139adda66a47939b2612971cb9b8ebee718277bbdbf1efbcce71bf1"

    @Test
    fun `reads every format 1 code the server writes`() {
        for (case in format1) {
            val expected =
                PairingLink(
                    caFingerprint =
                        case.input.caFingerprint
                            .replace(":", "")
                            .lowercase(),
                    httpsPort = case.input.httpsPort,
                    hosts = case.input.hosts,
                    code = case.input.code,
                )
            assertEquals(case.name, PairingCode.Valid(expected), PairingCode.parse(case.text))
        }
    }

    @Test
    fun `ignores parameters it doesn't know, and repeated hosts`() {
        val code = PairingCode.parse("http://10.0.0.2:8088/#v=1&ca=$fingerprint&p=8443&h=10.0.0.2&x=later&h=10.0.0.2")

        assertEquals(PairingCode.Valid(PairingLink(fingerprint, 8443, listOf("10.0.0.2"), null)), code)
    }

    @Test
    fun `drops hosts the app couldn't connect to`() {
        for (host in listOf("1:2", "::::", "a..b")) {
            val text = "http://10.0.0.2:8088/#v=1&ca=$fingerprint&p=8443&h=$host"
            assertEquals(host, PairingCode.NotPairing, PairingCode.parse(text))
        }
        val mixed = PairingCode.parse("http://10.0.0.2:8088/#v=1&ca=$fingerprint&p=8443&h=1:2&h=10.0.0.2")

        assertEquals(PairingCode.Valid(PairingLink(fingerprint, 8443, listOf("10.0.0.2"), null)), mixed)
    }

    @Test
    fun `asks for an update when the format is newer`() {
        assertEquals(PairingCode.NewerFormat(2), PairingCode.parse("http://10.0.0.2:8088/#v=2&future=yes"))
    }

    @Test
    fun `refuses anything that isn't a whole format 1 code`() {
        val notPairing =
            listOf(
                "MS1:work_order:7",
                "4607001234562",
                "https://10.0.0.2:8088/#v=1&ca=$fingerprint&p=8443&h=10.0.0.2",
                "http://10.0.0.2:8088/",
                "http://10.0.0.2:8088/#v=0&ca=$fingerprint&p=8443&h=10.0.0.2",
                "http://10.0.0.2:8088/#ca=$fingerprint&p=8443&h=10.0.0.2",
                "http://10.0.0.2:8088/#v=1&ca=${fingerprint.uppercase()}&p=8443&h=10.0.0.2",
                "http://10.0.0.2:8088/#v=1&ca=${fingerprint.drop(2)}&p=8443&h=10.0.0.2",
                "http://10.0.0.2:8088/#v=1&ca=$fingerprint&p=70000&h=10.0.0.2",
                "http://10.0.0.2:8088/#v=1&ca=$fingerprint&p=8443",
                "http://10.0.0.2:8088/#v=1&ca=$fingerprint&p=8443&h=evil.example%2Fpath",
                "http://10.0.0.2:8088/#v=1&ca=$fingerprint&p=8443&h=user%40host",
                "http://10.0.0.2:8088/#v=1&ca=$fingerprint&p=8443&h=%E0%A4%A",
                "not a link at all",
            )

        for (text in notPairing) assertEquals(text, PairingCode.NotPairing, PairingCode.parse(text))
    }
}
