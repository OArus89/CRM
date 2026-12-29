import {
  certificateFingerprint,
  createWorkshopCa,
  issueServerCertificate,
  serverCertificateNeedsReissue,
  type CertificateAndKey,
  type ServerNames,
} from '@motoservice/api';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export type TlsMaterial = {
  readonly caCertificatePem: string;
  readonly caFingerprint: string;
  /** The server certificate, then the CA certificate: a phone reads the CA from it when pairing. */
  readonly serverChainPem: string;
  readonly serverKeyPem: string;
};

const CA_CERTIFICATE = 'ca.crt';
const CA_KEY = 'ca.key';
const SERVER_CERTIFICATE = 'server.crt';
const SERVER_KEY = 'server.key';

/**
 * Loads the workshop CA from `tlsDir`, creating it on first run, and makes sure the server
 * certificate is current for `names`.
 *
 * Half a CA is an error, never a reason to make a new one: a new CA would cut off every paired
 * device.
 */
export async function loadTlsMaterial(
  tlsDir: string,
  names: ServerNames,
  now: Date,
): Promise<TlsMaterial> {
  await mkdir(tlsDir, { recursive: true, mode: 0o700 });

  let ca = await readPair(tlsDir, CA_CERTIFICATE, CA_KEY);
  if (ca === 'partial') {
    throw new Error(
      `Incomplete workshop CA in ${tlsDir}: restore ${CA_CERTIFICATE} and ${CA_KEY} from a backup`,
    );
  }
  if (ca === undefined) {
    ca = await createWorkshopCa(now);
    await writePair(tlsDir, CA_CERTIFICATE, CA_KEY, ca);
  }

  let server = await readPair(tlsDir, SERVER_CERTIFICATE, SERVER_KEY);
  if (
    server === undefined ||
    server === 'partial' ||
    serverCertificateNeedsReissue(server.certificatePem, ca.certificatePem, names, now)
  ) {
    server = await issueServerCertificate(ca, names, now);
    await writePair(tlsDir, SERVER_CERTIFICATE, SERVER_KEY, server);
  }

  return {
    caCertificatePem: ca.certificatePem,
    caFingerprint: certificateFingerprint(ca.certificatePem),
    serverChainPem: server.certificatePem + ca.certificatePem,
    serverKeyPem: server.privateKeyPem,
  };
}

async function readPair(
  dir: string,
  certificateFile: string,
  keyFile: string,
): Promise<CertificateAndKey | 'partial' | undefined> {
  const [certificatePem, privateKeyPem] = await Promise.all([
    readOptional(path.join(dir, certificateFile)),
    readOptional(path.join(dir, keyFile)),
  ]);
  if (certificatePem === undefined && privateKeyPem === undefined) return undefined;
  if (certificatePem === undefined || privateKeyPem === undefined) return 'partial';
  return { certificatePem, privateKeyPem };
}

async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Key first, each file written whole and then renamed into place, so a crash never tears one. */
async function writePair(
  dir: string,
  certificateFile: string,
  keyFile: string,
  pair: CertificateAndKey,
): Promise<void> {
  await writeAtomically(path.join(dir, keyFile), pair.privateKeyPem, 0o600);
  await writeAtomically(path.join(dir, certificateFile), pair.certificatePem, 0o644);
}

async function writeAtomically(file: string, content: string, mode: number): Promise<void> {
  const temporary = `${file}.tmp`;
  await writeFile(temporary, content, { mode });
  await rename(temporary, file);
}
