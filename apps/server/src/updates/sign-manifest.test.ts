import { createHash, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyManifest, type TrustedKey } from './manifest.ts';
import { writeSignedManifest, type SignInput } from './sign-manifest.ts';

const canary = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const KEYS: TrustedKey[] = [{ id: 'canary-1', channel: 'canary', publicKey: canary.publicKey }];
const pem = (key: typeof canary.privateKey) =>
  key.export({ format: 'pem', type: 'pkcs8' }).toString();
const tarball = Buffer.from('a release tarball');

const input: SignInput = {
  channel: 'canary',
  version: '0.1.0-canary.1',
  platform: 'linux-x64',
  tarball,
  url: 'https://api.github.com/repos/OArus89/CRM/releases/assets/1',
  rolloutPercent: 100,
  issuedAt: 1_767_000_000_000,
  notes: '',
  privateKey: pem(canary.privateKey),
  keys: KEYS,
};

describe('writeSignedManifest', () => {
  it('signs a manifest the servers accept, naming the tarball by size and SHA-256', () => {
    const manifest = verifyManifest(writeSignedManifest(input), 'canary', KEYS);

    expect(manifest).toEqual({
      format: 1,
      channel: 'canary',
      issuedAt: 1_767_000_000_000,
      version: '0.1.0-canary.1',
      rolloutPercent: 100,
      paused: false,
      notes: '',
      platforms: {
        'linux-x64': {
          url: input.url,
          size: tarball.length,
          sha256: createHash('sha256').update(tarball).digest('hex'),
        },
      },
    });
  });

  it('refuses a key the servers do not trust for the channel', () => {
    expect(() => writeSignedManifest({ ...input, privateKey: pem(other.privateKey) })).toThrow(
      'the key given is none the servers trust for the canary channel',
    );
    expect(() => writeSignedManifest({ ...input, channel: 'stable' })).toThrow(
      'the key given is none the servers trust for the stable channel',
    );
  });

  it('refuses what is not a manifest', () => {
    expect(() => writeSignedManifest({ ...input, version: 'latest' })).toThrow();
    expect(() => writeSignedManifest({ ...input, rolloutPercent: Number('lots') })).toThrow();
    expect(() => writeSignedManifest({ ...input, issuedAt: 0 })).toThrow();
  });
});
