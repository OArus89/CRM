import 'reflect-metadata';
import * as x509 from '@peculiar/x509';
import { X509Certificate, webcrypto } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import tls from 'node:tls';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  certificateFingerprint,
  createWorkshopCa,
  isPermittedDnsName,
  isPermittedIp,
  issueServerCertificate,
  serverCertificateNeedsReissue,
  type CertificateAndKey,
  type ServerNames,
} from './workshop-ca.ts';

// The real clock: the handshake tests check validity against it.
const NOW = new Date();
const DAY_MS = 24 * 60 * 60 * 1000;
const NAMES: ServerNames = { dnsNames: ['localhost'], ipAddresses: ['127.0.0.1', '::1'] };

let ca: CertificateAndKey;
let server: CertificateAndKey;

beforeAll(async () => {
  ca = await createWorkshopCa(NOW);
  server = await issueServerCertificate(ca, NAMES, NOW);
});

/** Opens a TLS connection to a server presenting `chainPem`, trusting only the workshop CA. */
async function handshake(
  chainPem: string,
  keyPem: string,
  servername: string,
): Promise<{ authorized: boolean; error: string | undefined }> {
  const listener = tls.createServer({ cert: chainPem, key: keyPem }, (socket) => socket.end());
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const { port } = listener.address() as AddressInfo;
  try {
    return await new Promise((resolve, reject) => {
      const socket = tls.connect(
        { host: '127.0.0.1', port, servername, ca: ca.certificatePem, rejectUnauthorized: false },
        () => {
          resolve({
            authorized: socket.authorized,
            // Node sets a string code here, whatever its type declaration says.
            error: socket.authorized ? undefined : String(socket.authorizationError),
          });
          socket.end();
        },
      );
      socket.on('error', reject);
    });
  } finally {
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  }
}

describe('workshop CA', () => {
  it('is a CA that may sign only end-entity certificates, under critical name constraints', () => {
    const certificate = new x509.X509Certificate(ca.certificatePem);
    const basic = certificate.getExtension(x509.BasicConstraintsExtension);
    const constraints = certificate.getExtension('2.5.29.30');

    expect(basic?.ca).toBe(true);
    expect(basic?.pathLength).toBe(0);
    expect(constraints?.critical).toBe(true);
    expect(new X509Certificate(ca.certificatePem).ca).toBe(true);
  });

  it('encodes the constraints in DER, without the default minimum (strict parsers reject it)', () => {
    const extension = new x509.X509Certificate(ca.certificatePem).getExtension('2.5.29.30');
    const value = Buffer.from(new Uint8Array(extension?.value ?? new ArrayBuffer(0)));

    expect(value.length).toBeGreaterThan(0);
    // [0] IMPLICIT INTEGER 0 would be the explicit encoding of `minimum DEFAULT 0`.
    expect(value.includes(Buffer.from([0x80, 0x01, 0x00]))).toBe(false);
  });

  it('gets a fresh key and name every time', async () => {
    const other = await createWorkshopCa(NOW);

    expect(certificateFingerprint(other.certificatePem)).not.toBe(
      certificateFingerprint(ca.certificatePem),
    );
    expect(new X509Certificate(other.certificatePem).subject).not.toBe(
      new X509Certificate(ca.certificatePem).subject,
    );
  });

  it('is valid at once even when made with a clock 14 hours ahead', async () => {
    // A hardware clock kept in local time, read as UTC before NTP corrects it.
    const early = await createWorkshopCa(new Date(NOW.getTime() + 14 * 60 * 60 * 1000));

    expect(new Date(new X509Certificate(early.certificatePem).validFrom).getTime()).toBeLessThan(
      NOW.getTime(),
    );
  });
});

describe('server certificate', () => {
  it('chains to the CA and covers the requested names', () => {
    const certificate = new X509Certificate(server.certificatePem);
    const issuer = new X509Certificate(ca.certificatePem);

    expect(certificate.checkIssued(issuer)).toBe(true);
    expect(certificate.verify(issuer.publicKey)).toBe(true);
    expect(certificate.checkHost('localhost')).toBe('localhost');
    expect(certificate.checkIP('127.0.0.1')).toBe('127.0.0.1');
    expect(certificate.ca).toBe(false);
  });

  it('passes a real TLS handshake for a client that trusts only the workshop CA', async () => {
    const result = await handshake(
      server.certificatePem + ca.certificatePem,
      server.privateKeyPem,
      'localhost',
    );

    expect(result).toEqual({ authorized: true, error: undefined });
  });

  it('refuses names outside the constraints', async () => {
    await expect(
      issueServerCertificate(ca, { dnsNames: ['example.com'], ipAddresses: [] }, NOW),
    ).rejects.toThrow('example.com');
    await expect(
      issueServerCertificate(ca, { dnsNames: [], ipAddresses: ['8.8.8.8'] }, NOW),
    ).rejects.toThrow('8.8.8.8');
  });

  it('cannot be stretched to a public name: clients enforce the CA constraints', async () => {
    // Sign certificates with the CA key directly, as a thief with a copy of the key could. Only
    // the name differs between the two, so the rejection comes from the name constraints. (Node
    // reports OpenSSL's "permitted subtree violation" only as UNSPECIFIED.)
    const local = await signWithCaKey('workshop.local');
    const forged = await signWithCaKey('example.com');

    expect(await handshake(local.chainPem, local.keyPem, 'workshop.local')).toEqual({
      authorized: true,
      error: undefined,
    });
    expect((await handshake(forged.chainPem, forged.keyPem, 'example.com')).authorized).toBe(false);
  });

  describe('needs reissuing', () => {
    it('not right after issue, however the addresses are spelled', () => {
      const respelled: ServerNames = {
        dnsNames: ['LOCALHOST'],
        ipAddresses: ['0:0:0:0:0:0:0:1', '127.0.0.1'],
      };

      expect(
        serverCertificateNeedsReissue(server.certificatePem, ca.certificatePem, respelled, NOW),
      ).toBe(false);
    });

    it('when the server has a new address', () => {
      const moved: ServerNames = { ...NAMES, ipAddresses: [...NAMES.ipAddresses, '192.168.1.236'] };

      expect(
        serverCertificateNeedsReissue(server.certificatePem, ca.certificatePem, moved, NOW),
      ).toBe(true);
    });

    it('within 30 days of expiry', () => {
      const later = new Date(NOW.getTime() + 370 * DAY_MS);

      expect(
        serverCertificateNeedsReissue(server.certificatePem, ca.certificatePem, NAMES, later),
      ).toBe(true);
    });

    it('when it was issued by another CA', async () => {
      const otherCa = await createWorkshopCa(NOW);

      expect(
        serverCertificateNeedsReissue(server.certificatePem, otherCa.certificatePem, NAMES, NOW),
      ).toBe(true);
    });

    it('when it is not valid yet: it was issued while the clock ran ahead', async () => {
      const ahead = await issueServerCertificate(ca, NAMES, new Date(NOW.getTime() + 3 * DAY_MS));

      expect(
        serverCertificateNeedsReissue(ahead.certificatePem, ca.certificatePem, NAMES, NOW),
      ).toBe(true);
    });
  });
});

/** A certificate for `dnsName` signed with the CA key, bypassing issueServerCertificate's checks. */
async function signWithCaKey(dnsName: string): Promise<{ chainPem: string; keyPem: string }> {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const [caKeyDer] = x509.PemConverter.decode(ca.privateKeyPem);
  const caKey = await webcrypto.subtle.importKey(
    'pkcs8',
    caKeyDer ?? new ArrayBuffer(0),
    algorithm,
    false,
    ['sign'],
  );
  const keys = await webcrypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const certificate = await x509.X509CertificateGenerator.create({
    subject: 'CN=Test server',
    issuer: new x509.X509Certificate(ca.certificatePem).subjectName,
    notBefore: new Date(NOW.getTime() - DAY_MS),
    notAfter: new Date(NOW.getTime() + DAY_MS),
    publicKey: keys.publicKey,
    signingKey: caKey,
    signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
    extensions: [new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: dnsName }])],
  });
  const keyPem = x509.PemConverter.encode(
    await webcrypto.subtle.exportKey('pkcs8', keys.privateKey),
    'PRIVATE KEY',
  );
  return { chainPem: `${certificate.toString('pem')}\n${ca.certificatePem}`, keyPem };
}

describe('name constraints', () => {
  it.each([
    ['192.168.1.236', true],
    ['10.20.30.40', true],
    ['172.16.0.1', true],
    ['172.32.0.1', false],
    ['127.0.0.1', true],
    ['8.8.8.8', false],
    ['::1', true],
    ['fd12:3456::1', true],
    ['2001:db8::1', false],
    ['not an address', false],
  ])('IP %s permitted: %s', (ip, permitted) => {
    expect(isPermittedIp(ip)).toBe(permitted);
  });

  it.each([
    ['localhost', true],
    ['workshop.local', true],
    ['WORKSHOP.LOCAL', true],
    ['example.com', false],
    ['local.example.com', false],
    ['notlocal', false],
  ])('DNS name %s permitted: %s', (name, permitted) => {
    expect(isPermittedDnsName(name)).toBe(permitted);
  });
});
