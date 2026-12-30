import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ManifestError,
  signManifest,
  verifyManifest,
  type Manifest,
  type TrustedKey,
} from './manifest.ts';

type Envelope = { signed: string; signatures: { keyId: string; signature: string }[] };

const canaryPair = generateKeyPairSync('ed25519');
const stablePair = generateKeyPairSync('ed25519');
const strangerPair = generateKeyPairSync('ed25519');

const KEYS: TrustedKey[] = [
  { id: 'canary-1', channel: 'canary', publicKey: canaryPair.publicKey },
  { id: 'stable-1', channel: 'stable', publicKey: stablePair.publicKey },
];

const MANIFEST: Manifest = {
  format: 1,
  channel: 'canary',
  issuedAt: 1_767_000_000_000,
  version: '1.2.0-canary.3',
  rolloutPercent: 100,
  paused: false,
  notes: '',
  platforms: {
    'linux-x64': {
      url: 'https://api.github.com/repos/OArus89/CRM/releases/assets/1',
      size: 1000,
      sha256: 'a'.repeat(64),
    },
  },
};

function refusal(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    if (error instanceof ManifestError) return error.message;
    throw error;
  }
  throw new Error('the manifest was accepted');
}

describe('verifyManifest', () => {
  it('accepts a manifest that a trusted key of its channel signed', () => {
    const text = signManifest(MANIFEST, 'canary-1', canaryPair.privateKey);

    expect(verifyManifest(text, 'canary', KEYS)).toEqual(MANIFEST);
  });

  it('refuses a manifest changed after it was signed', () => {
    const envelope = JSON.parse(
      signManifest(MANIFEST, 'canary-1', canaryPair.privateKey),
    ) as Envelope;
    envelope.signed = envelope.signed.replace('1.2.0-canary.3', '1.2.0-canary.4');

    expect(refusal(() => verifyManifest(JSON.stringify(envelope), 'canary', KEYS))).toBe(
      'no canary key it trusts signed it',
    );
  });

  it('refuses a key it does not know, even under the name of one it trusts', () => {
    const unknown = signManifest(MANIFEST, 'canary-2', strangerPair.privateKey);
    const forged = signManifest(MANIFEST, 'canary-1', strangerPair.privateKey);

    expect(refusal(() => verifyManifest(unknown, 'canary', KEYS))).toBe(
      'no canary key it trusts signed it',
    );
    expect(refusal(() => verifyManifest(forged, 'canary', KEYS))).toBe(
      'no canary key it trusts signed it',
    );
  });

  it('refuses the canary key for the stable channel', () => {
    const text = signManifest(
      { ...MANIFEST, channel: 'stable' },
      'canary-1',
      canaryPair.privateKey,
    );

    expect(refusal(() => verifyManifest(text, 'stable', KEYS))).toBe(
      'no stable key it trusts signed it',
    );
  });

  it('refuses a manifest of one channel served as the other', () => {
    const text = signManifest(MANIFEST, 'stable-1', stablePair.privateKey);

    expect(refusal(() => verifyManifest(text, 'stable', KEYS))).toBe(
      'it is signed for canary, not stable',
    );
  });

  it('accepts a manifest when one of its signatures is by a trusted key', () => {
    const envelope = JSON.parse(
      signManifest(MANIFEST, 'canary-1', canaryPair.privateKey),
    ) as Envelope;
    envelope.signatures.unshift({ keyId: 'canary-0', signature: 'bm90IGEgc2lnbmF0dXJl' });

    expect(verifyManifest(JSON.stringify(envelope), 'canary', KEYS).version).toBe('1.2.0-canary.3');
  });

  it('refuses text that is not a signed manifest, and a signed text that is not a manifest', () => {
    const signed = JSON.stringify({ format: 1, channel: 'canary' });
    const signature = sign(null, Buffer.from(signed), canaryPair.privateKey).toString('base64');
    const incomplete = JSON.stringify({ signed, signatures: [{ keyId: 'canary-1', signature }] });

    expect(refusal(() => verifyManifest('<html>', 'canary', KEYS))).toBe(
      'it is not a signed manifest',
    );
    expect(refusal(() => verifyManifest(incomplete, 'canary', KEYS))).toBe(
      'what was signed is not a manifest',
    );
  });
});
