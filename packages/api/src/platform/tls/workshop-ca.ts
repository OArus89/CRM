// tsyringe, which @peculiar/x509 uses internally, needs this polyfill loaded first.
import 'reflect-metadata';
import {
  GeneralName,
  GeneralSubtree,
  GeneralSubtrees,
  id_ce_nameConstraints,
  NameConstraints,
} from '@peculiar/asn1-x509';
import { AsnConvert } from '@peculiar/asn1-schema';
import * as x509 from '@peculiar/x509';
import { X509Certificate as NodeX509Certificate, randomBytes, webcrypto } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

x509.cryptoProvider.set(webcrypto);

/**
 * The workshop CA (architecture §7.2). The server generates it at first run, issues its own HTTPS
 * certificate from it, and PCs and phones trust it instead of any public CA.
 */

/** Private networks plus loopback: the only addresses a workshop certificate is valid for. */
export const PERMITTED_IP_RANGES = [
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '127.0.0.0/8',
  '::1/128',
  'fc00::/7',
] as const;

/** `localhost` and mDNS `.local` names, with any labels to their left (RFC 5280 §4.2.1.10). */
export const PERMITTED_DNS_NAMES = ['localhost', 'local'] as const;

/** A PEM certificate and its PKCS #8 PEM private key. */
export type CertificateAndKey = {
  readonly certificatePem: string;
  readonly privateKeyPem: string;
};

/** The names a server certificate is issued for. */
export type ServerNames = {
  readonly dnsNames: readonly string[];
  readonly ipAddresses: readonly string[];
};

const KEY_ALGORITHM: webcrypto.EcKeyGenParams = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGNING_ALGORITHM: webcrypto.EcdsaParams = { name: 'ECDSA', hash: 'SHA-256' };

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Certificates start a day before they are made. That covers a client clock that runs behind,
 * and a server clock that runs ahead when they are made: a hardware clock kept in local time
 * puts Linux up to 14 hours ahead until NTP corrects it. A CA made then must not stay "not yet
 * valid", because it is never replaced.
 */
const BACKDATE_MS = DAY_MS;
const CA_VALIDITY_MS = 20 * 365 * DAY_MS;
/** With the backdating, 398 days in all: what some clients accept for a server certificate. */
const SERVER_VALIDITY_MS = 397 * DAY_MS;
/** A server certificate is replaced once it has less than this left. */
const SERVER_RENEWAL_MS = 30 * DAY_MS;

const permittedIps = new BlockList();
for (const range of PERMITTED_IP_RANGES) {
  const [address = '', prefix = ''] = range.split('/');
  permittedIps.addSubnet(address, Number(prefix), isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

export function isPermittedIp(ip: string): boolean {
  const family = isIP(ip);
  return family !== 0 && permittedIps.check(ip, family === 6 ? 'ipv6' : 'ipv4');
}

export function isPermittedDnsName(name: string): boolean {
  const lower = name.toLowerCase();
  return PERMITTED_DNS_NAMES.some((base) => lower === base || lower.endsWith(`.${base}`));
}

/** The SHA-256 fingerprint of a certificate, as `AB:CD:…`: what people compare on two screens. */
export function certificateFingerprint(certificatePem: string): string {
  return new NodeX509Certificate(certificatePem).fingerprint256;
}

/** The DER bytes of a PEM certificate, for download as `.crt`. */
export function certificateDer(certificatePem: string): Buffer {
  return new NodeX509Certificate(certificatePem).raw;
}

/** Creates a new workshop CA. */
export async function createWorkshopCa(now: Date): Promise<CertificateAndKey> {
  const keys = await generateKeys();
  // The short ID tells two workshops' CAs apart in a PC's certificate store.
  const shortId = randomBytes(4).toString('hex').toUpperCase();
  const certificate = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: randomSerialNumber(),
    name: `CN=MotoService workshop CA ${shortId}, O=MotoService`,
    notBefore: new Date(now.getTime() - BACKDATE_MS),
    notAfter: new Date(now.getTime() + CA_VALIDITY_MS),
    keys,
    signingAlgorithm: SIGNING_ALGORITHM,
    extensions: [
      // A CA that may issue only end-entity certificates.
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(
        x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
        true,
      ),
      nameConstraintsExtension(),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });
  return {
    certificatePem: pemText(certificate.toString('pem')),
    privateKeyPem: await exportPrivateKey(keys.privateKey),
  };
}

/**
 * Issues the server's HTTPS certificate from the workshop CA. Every name must lie within the CA's
 * name constraints, or clients would reject the certificate.
 */
export async function issueServerCertificate(
  ca: CertificateAndKey,
  names: ServerNames,
  now: Date,
): Promise<CertificateAndKey> {
  const outside = [
    ...names.dnsNames.filter((name) => !isPermittedDnsName(name)),
    ...names.ipAddresses.filter((ip) => !isPermittedIp(ip)),
  ];
  if (outside.length > 0) {
    throw new Error(`Outside the workshop CA's name constraints: ${outside.join(', ')}`);
  }
  if (names.dnsNames.length + names.ipAddresses.length === 0) {
    throw new Error('A server certificate needs at least one name');
  }

  const caCertificate = new x509.X509Certificate(ca.certificatePem);
  const caKey = await importPrivateKey(ca.privateKeyPem);
  const keys = await generateKeys();
  const certificate = await x509.X509CertificateGenerator.create({
    serialNumber: randomSerialNumber(),
    subject: 'CN=MotoService server, O=MotoService',
    issuer: caCertificate.subjectName,
    notBefore: new Date(now.getTime() - BACKDATE_MS),
    notAfter: new Date(now.getTime() + SERVER_VALIDITY_MS),
    publicKey: keys.publicKey,
    signingKey: caKey,
    signingAlgorithm: SIGNING_ALGORITHM,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension([
        ...names.dnsNames.map((value) => ({ type: 'dns' as const, value })),
        ...names.ipAddresses.map((value) => ({ type: 'ip' as const, value })),
      ]),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
      await x509.AuthorityKeyIdentifierExtension.create(caCertificate.publicKey),
    ],
  });
  return {
    certificatePem: pemText(certificate.toString('pem')),
    privateKeyPem: await exportPrivateKey(keys.privateKey),
  };
}

/**
 * Whether the server certificate must be issued again (architecture §7.1): it no longer chains to
 * the CA, it isn't valid yet (it was issued while the clock ran ahead), it expires within 30 days,
 * or the server's names have changed.
 */
export function serverCertificateNeedsReissue(
  serverCertificatePem: string,
  caCertificatePem: string,
  names: ServerNames,
  now: Date,
): boolean {
  const server = new NodeX509Certificate(serverCertificatePem);
  const ca = new NodeX509Certificate(caCertificatePem);
  if (!server.checkIssued(ca) || !server.verify(ca.publicKey)) return true;
  if (new Date(server.validFrom).getTime() > now.getTime()) return true;
  if (new Date(server.validTo).getTime() - now.getTime() < SERVER_RENEWAL_MS) return true;
  return !sameNames(subjectAltNames(serverCertificatePem), names);
}

function subjectAltNames(certificatePem: string): ServerNames {
  const extension = new x509.X509Certificate(certificatePem).getExtension(
    x509.SubjectAlternativeNameExtension,
  );
  const items = extension?.names.items ?? [];
  return {
    dnsNames: items.filter((name) => name.type === 'dns').map((name) => name.value),
    ipAddresses: items.filter((name) => name.type === 'ip').map((name) => name.value),
  };
}

function sameNames(a: ServerNames, b: ServerNames): boolean {
  const key = (names: ServerNames) =>
    [
      ...names.dnsNames.map((name) => `dns:${name.toLowerCase()}`),
      ...names.ipAddresses.map((ip) => `ip:${canonicalIp(ip)}`),
    ]
      .sort()
      .join('|');
  return key(a) === key(b);
}

/** One spelling per address, so `::1` and `0:0:0:0:0:0:0:1` compare equal. */
function canonicalIp(ip: string): string {
  return isIP(ip) === 6 ? new URL(`http://[${ip}]`).hostname : new URL(`http://${ip}`).hostname;
}

function nameConstraintsExtension(): x509.Extension {
  const subtrees = [
    ...PERMITTED_DNS_NAMES.map(
      (dNSName) => new GeneralSubtree({ base: new GeneralName({ dNSName }) }),
    ),
    ...PERMITTED_IP_RANGES.map(
      (iPAddress) => new GeneralSubtree({ base: new GeneralName({ iPAddress }) }),
    ),
  ];
  const value = AsnConvert.serialize(
    new NameConstraints({ permittedSubtrees: new GeneralSubtrees(subtrees) }),
  );
  // Critical, so a client that can't enforce the constraints rejects the CA instead of ignoring them.
  return new x509.Extension(id_ce_nameConstraints, true, value);
}

async function generateKeys(): Promise<webcrypto.CryptoKeyPair> {
  return webcrypto.subtle.generateKey(KEY_ALGORITHM, true, ['sign', 'verify']);
}

async function exportPrivateKey(key: webcrypto.CryptoKey): Promise<string> {
  const der = await webcrypto.subtle.exportKey('pkcs8', key);
  return pemText(x509.PemConverter.encode(der, 'PRIVATE KEY'));
}

/** PEM with LF line ends and a final newline, so blocks can be concatenated into a chain. */
function pemText(pem: string): string {
  const lf = pem.replaceAll('\r\n', '\n');
  return lf.endsWith('\n') ? lf : `${lf}\n`;
}

async function importPrivateKey(pem: string): Promise<webcrypto.CryptoKey> {
  const [der] = x509.PemConverter.decode(pem);
  if (der === undefined) throw new Error('No private key in the PEM text');
  return webcrypto.subtle.importKey('pkcs8', der, KEY_ALGORITHM, false, ['sign']);
}

/** 16 random bytes with the top bit clear, so the serial number is positive. */
function randomSerialNumber(): string {
  const bytes = randomBytes(16);
  bytes[0] = (bytes[0] ?? 0) & 0x7f;
  return bytes.toString('hex');
}
