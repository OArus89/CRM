import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadTlsMaterial } from './tls-store.ts';

const NAMES = { dnsNames: ['localhost'], ipAddresses: ['127.0.0.1'] };
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date();

let tlsDir: string;

beforeEach(async () => {
  tlsDir = path.join(await mkdtemp(path.join(os.tmpdir(), 'motoservice-tls-')), 'tls');
});

afterEach(async () => {
  await rm(path.dirname(tlsDir), { recursive: true, force: true });
});

const read = (...parts: string[]) => readFile(path.join(tlsDir, ...parts), 'utf8');

/** Whether the file system keeps Unix permission bits; Windows doesn't. */
async function keepsPermissionBits(dir: string): Promise<boolean> {
  const probe = path.join(dir, 'mode-probe');
  await writeFile(probe, '', { mode: 0o600 });
  const kept = ((await stat(probe)).mode & 0o777) === 0o600;
  await rm(probe);
  return kept;
}

describe('loadTlsMaterial', () => {
  it('creates the CA once and then keeps it and the server certificate', async () => {
    const first = await loadTlsMaterial(tlsDir, NAMES, NOW);
    const second = await loadTlsMaterial(tlsDir, NAMES, NOW);

    expect(second).toEqual(first);
    expect(await read('ca', 'ca.crt')).toBe(first.caCertificatePem);
    expect(first.serverChainPem.endsWith(first.caCertificatePem)).toBe(true);
  });

  it('issues a new server certificate when the names change, under the same CA', async () => {
    const first = await loadTlsMaterial(tlsDir, NAMES, NOW);
    const moved = await loadTlsMaterial(
      tlsDir,
      { dnsNames: ['localhost'], ipAddresses: ['192.168.1.20'] },
      NOW,
    );

    expect(moved.caFingerprint).toBe(first.caFingerprint);
    expect(moved.serverKeyPem).not.toBe(first.serverKeyPem);
  });

  it('issues a new server certificate when the key on disk does not match it', async () => {
    // As after a crash between writing server.key and server.crt during a reissue.
    const first = await loadTlsMaterial(tlsDir, NAMES, NOW);
    const other = path.join(path.dirname(tlsDir), 'other');
    const stray = await loadTlsMaterial(other, NAMES, NOW);
    await writeFile(path.join(tlsDir, 'server.key'), stray.serverKeyPem);

    const recovered = await loadTlsMaterial(tlsDir, NAMES, NOW);

    expect(recovered.caFingerprint).toBe(first.caFingerprint);
    expect(recovered.serverKeyPem).toBe(await read('server.key'));
    expect(recovered.serverChainPem).not.toBe(first.serverChainPem);
  });

  it('issues a new server certificate when the clock ran ahead at issue', async () => {
    const ahead = await loadTlsMaterial(tlsDir, NAMES, new Date(NOW.getTime() + 3 * DAY_MS));
    const corrected = await loadTlsMaterial(tlsDir, NAMES, NOW);

    expect(corrected.caFingerprint).toBe(ahead.caFingerprint);
    expect(corrected.serverChainPem).not.toBe(ahead.serverChainPem);
  });

  it('discards a CA left half-written by an interrupted first run', async () => {
    await mkdir(path.join(tlsDir, 'ca.new'), { recursive: true });
    await writeFile(path.join(tlsDir, 'ca.new', 'ca.key'), 'half-written');

    const material = await loadTlsMaterial(tlsDir, NAMES, NOW);

    expect(await read('ca', 'ca.crt')).toBe(material.caCertificatePem);
    await expect(stat(path.join(tlsDir, 'ca.new'))).rejects.toThrow();
  });

  it.each([
    ['the certificate is missing', 'ca.crt'],
    ['the key is missing', 'ca.key'],
  ])('refuses to replace an established CA when %s', async (_case, missing) => {
    await loadTlsMaterial(tlsDir, NAMES, NOW);
    await rm(path.join(tlsDir, 'ca', missing));

    await expect(loadTlsMaterial(tlsDir, NAMES, NOW)).rejects.toThrow('restore the ca directory');
  });

  it('refuses to replace an established CA whose key does not match it', async () => {
    await loadTlsMaterial(tlsDir, NAMES, NOW);
    const other = await loadTlsMaterial(path.join(path.dirname(tlsDir), 'other'), NAMES, NOW);
    await writeFile(path.join(tlsDir, 'ca', 'ca.key'), other.serverKeyPem);

    await expect(loadTlsMaterial(tlsDir, NAMES, NOW)).rejects.toThrow('incomplete or damaged');
  });

  it('writes a key over a leftover temporary file without keeping its permissions', async () => {
    await mkdir(tlsDir, { recursive: true });
    await writeFile(path.join(tlsDir, 'server.key.tmp'), 'stale', { mode: 0o666 });

    await loadTlsMaterial(tlsDir, NAMES, NOW);

    await expect(stat(path.join(tlsDir, 'server.key.tmp'))).rejects.toThrow();
    if (await keepsPermissionBits(path.dirname(tlsDir))) {
      expect((await stat(path.join(tlsDir, 'server.key'))).mode & 0o777).toBe(0o600);
      expect((await stat(path.join(tlsDir, 'ca', 'ca.key'))).mode & 0o777).toBe(0o600);
      expect((await stat(tlsDir)).mode & 0o777).toBe(0o700);
    }
  });
});
