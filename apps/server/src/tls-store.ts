import {
  certificateFingerprint,
  createWorkshopCa,
  issueServerCertificate,
  serverCertificateNeedsReissue,
  type CertificateAndKey,
  type ServerNames,
} from '@motoservice/api';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { chmod, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

export type TlsMaterial = {
  readonly caCertificatePem: string;
  readonly caFingerprint: string;
  /** The server certificate, then the CA certificate: a phone reads the CA from it when pairing. */
  readonly serverChainPem: string;
  readonly serverKeyPem: string;
};

/**
 * Layout of the TLS directory:
 * - `ca/ca.crt` and `ca/ca.key`: the workshop CA. The `ca/` directory appears only once both
 *   files are complete (they are written into `ca.new/` and renamed), so a CA is either fully
 *   there or was never established.
 * - `server.crt` and `server.key`: the server certificate, which can always be issued again.
 */
const CA_DIR = 'ca';
const CA_STAGING_DIR = 'ca.new';
const CA_CERTIFICATE = 'ca.crt';
const CA_KEY = 'ca.key';
const SERVER_CERTIFICATE = 'server.crt';
const SERVER_KEY = 'server.key';

/**
 * Loads the workshop CA from `tlsDir`, creating it on first run, and makes sure the server
 * certificate is current for `names`.
 *
 * A damaged CA is an error, never a reason to make a new one: a new CA would cut off every
 * paired device.
 */
export async function loadTlsMaterial(
  tlsDir: string,
  names: ServerNames,
  now: Date,
): Promise<TlsMaterial> {
  await mkdir(tlsDir, { recursive: true });
  // mkdir applies its mode only when it creates the directory.
  await chmod(tlsDir, 0o700);
  const ca = await loadOrCreateCa(tlsDir, now);
  const server = await loadOrIssueServerCertificate(tlsDir, ca, names, now);
  return {
    caCertificatePem: ca.certificatePem,
    caFingerprint: certificateFingerprint(ca.certificatePem),
    serverChainPem: server.certificatePem + ca.certificatePem,
    serverKeyPem: server.privateKeyPem,
  };
}

async function loadOrCreateCa(tlsDir: string, now: Date): Promise<CertificateAndKey> {
  const caDir = path.join(tlsDir, CA_DIR);
  if (await exists(caDir)) {
    const ca = await readPair(caDir, CA_CERTIFICATE, CA_KEY);
    if (ca === undefined || !keyMatchesCertificate(ca)) {
      throw new Error(
        `The workshop CA in ${caDir} is incomplete or damaged: restore the ${CA_DIR} directory from a backup`,
      );
    }
    return ca;
  }

  // No CA was ever established. Anything in the staging directory is left from a first run that
  // was interrupted, so it is discarded.
  const stagingDir = path.join(tlsDir, CA_STAGING_DIR);
  await rm(stagingDir, { recursive: true, force: true });
  await mkdir(stagingDir);
  const ca = await createWorkshopCa(now);
  await writeDurably(path.join(stagingDir, CA_KEY), ca.privateKeyPem, 0o600);
  await writeDurably(path.join(stagingDir, CA_CERTIFICATE), ca.certificatePem, 0o644);
  await rename(stagingDir, caDir);
  await syncDirectory(tlsDir);
  return ca;
}

async function loadOrIssueServerCertificate(
  tlsDir: string,
  ca: CertificateAndKey,
  names: ServerNames,
  now: Date,
): Promise<CertificateAndKey> {
  const current = await readPair(tlsDir, SERVER_CERTIFICATE, SERVER_KEY);
  if (current !== undefined && serverCertificateIsCurrent(current, ca, names, now)) return current;

  const server = await issueServerCertificate(ca, names, now);
  // A crash between these two writes leaves a key that doesn't match the certificate, and the
  // next start issues a new pair.
  await writeDurably(path.join(tlsDir, SERVER_KEY), server.privateKeyPem, 0o600);
  await writeDurably(path.join(tlsDir, SERVER_CERTIFICATE), server.certificatePem, 0o644);
  return server;
}

function serverCertificateIsCurrent(
  server: CertificateAndKey,
  ca: CertificateAndKey,
  names: ServerNames,
  now: Date,
): boolean {
  try {
    return (
      keyMatchesCertificate(server) &&
      !serverCertificateNeedsReissue(server.certificatePem, ca.certificatePem, names, now)
    );
  } catch {
    // An unreadable certificate is simply replaced.
    return false;
  }
}

function keyMatchesCertificate(pair: CertificateAndKey): boolean {
  try {
    return new X509Certificate(pair.certificatePem).checkPrivateKey(
      createPrivateKey(pair.privateKeyPem),
    );
  } catch {
    return false;
  }
}

/** Both files, or undefined when either is missing. */
async function readPair(
  dir: string,
  certificateFile: string,
  keyFile: string,
): Promise<CertificateAndKey | undefined> {
  const [certificatePem, privateKeyPem] = await Promise.all([
    readOptional(path.join(dir, certificateFile)),
    readOptional(path.join(dir, keyFile)),
  ]);
  if (certificatePem === undefined || privateKeyPem === undefined) return undefined;
  return { certificatePem, privateKeyPem };
}

async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return undefined;
    throw error;
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return false;
    throw error;
  }
}

/**
 * Writes `file` so that after a crash or power loss it holds either its old or its new content:
 * a new temporary file, flushed to disk, renamed into place, then the directory flushed.
 */
async function writeDurably(file: string, content: string, mode: number): Promise<void> {
  const temporary = `${file}.tmp`;
  // A leftover temporary file could carry wider permissions than `mode`.
  await rm(temporary, { force: true });
  const handle = await open(temporary, 'wx', mode);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
  await syncDirectory(path.dirname(file));
}

/** Makes a rename in `dir` durable, where the file system allows a directory to be flushed. */
async function syncDirectory(dir: string): Promise<void> {
  let handle;
  try {
    handle = await open(dir, 'r');
  } catch (error) {
    // Windows can't open a directory as a file; its renames are written through anyway.
    if (hasCode(error, 'EISDIR', 'EPERM', 'EACCES')) return;
    throw error;
  }
  try {
    await handle.sync();
  } catch (error) {
    if (!hasCode(error, 'EPERM', 'EINVAL', 'EBADF')) throw error;
  } finally {
    await handle.close();
  }
}

function hasCode(error: unknown, ...codes: string[]): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    codes.includes(error.code)
  );
}
