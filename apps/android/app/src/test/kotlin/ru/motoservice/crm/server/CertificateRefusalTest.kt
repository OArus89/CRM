package ru.motoservice.crm.server

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.security.cert.CertificateException
import javax.net.ssl.SSLException
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLPeerUnverifiedException

class CertificateRefusalTest {
    @Test
    fun `a refused chain or a name that doesn't match is a certificate refusal`() {
        val refused = SSLHandshakeException("Trust anchor not found").apply { initCause(CertificateException("not the workshop CA")) }

        assertTrue(isCertificateRefusal(refused))
        assertTrue(isCertificateRefusal(SSLPeerUnverifiedException("Hostname 10.0.0.2 not verified")))
    }

    @Test
    fun `a connection that breaks during the handshake is a network failure`() {
        assertFalse(isCertificateRefusal(SSLException("Connection reset")))
        assertFalse(isCertificateRefusal(SSLHandshakeException("Read error: I/O error during system call, Connection reset by peer")))
        assertFalse(isCertificateRefusal(IOException("timeout")))
    }
}
