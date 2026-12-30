import { sign, verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { VERSION_PATTERN } from './semver.ts';

export type Channel = 'canary' | 'stable';

/** A public key a server trusts for one channel's manifests (release-process §4). */
export type TrustedKey = {
  readonly id: string;
  readonly channel: Channel;
  readonly publicKey: KeyObject;
};

/**
 * What the feed serves as canary.json or stable.json: the manifest as the exact text that was
 * signed, so that no reformatting can change what the signatures cover, and one signature or more,
 * so that a new key can sign alongside the old one while servers learn it.
 */
const envelopeSchema = z.object({
  signed: z.string(),
  signatures: z
    .array(z.object({ keyId: z.string().max(100), signature: z.string().max(200) }))
    .min(1)
    .max(10),
});

const versionSchema = z.string().regex(VERSION_PATTERN);

/** A channel manifest (release-process §4). Unknown fields are dropped, for later additions. */
export const manifestSchema = z.object({
  format: z.literal(1),
  channel: z.enum(['canary', 'stable']),
  /**
   * When the release workflow signed it, in ms since the epoch. A server refuses a manifest older
   * than one it has seen, so that a stale copy can't undo a pause or a lower rollout.
   */
  issuedAt: z.number().int().positive(),
  version: versionSchema,
  /** The oldest version that may update to this one directly. */
  minimumVersion: versionSchema.optional(),
  rolloutPercent: z.number().int().min(0).max(100),
  paused: z.boolean(),
  /** The release notes for the owner, in Russian: "what's new". */
  notes: z.string().max(20_000).default(''),
  /** By platform, such as linux-x64: where the release tarball is, and what it must be. */
  platforms: z.record(
    z.string(),
    z.object({
      url: z.url(),
      size: z.number().int().positive(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    }),
  ),
});

export type Manifest = z.output<typeof manifestSchema>;

/** Why a manifest is not to be trusted. */
export class ManifestError extends Error {}

/**
 * The manifest in TEXT, if one of CHANNEL's trusted keys signed it and it names CHANNEL: a key of
 * one channel can't sign for the other, and canary.json can't be passed off as stable.json.
 */
export function verifyManifest(
  text: string,
  channel: Channel,
  keys: readonly TrustedKey[],
): Manifest {
  let envelope: z.output<typeof envelopeSchema>;
  try {
    envelope = envelopeSchema.parse(JSON.parse(text));
  } catch {
    throw new ManifestError('it is not a signed manifest');
  }
  const signed = Buffer.from(envelope.signed, 'utf8');
  const trusted = envelope.signatures.some(({ keyId, signature }) => {
    const key = keys.find((candidate) => candidate.id === keyId && candidate.channel === channel);
    if (key === undefined) return false;
    try {
      return verify(null, signed, key.publicKey, Buffer.from(signature, 'base64'));
    } catch {
      return false;
    }
  });
  if (!trusted) throw new ManifestError(`no ${channel} key it trusts signed it`);

  let manifest: Manifest;
  try {
    manifest = manifestSchema.parse(JSON.parse(envelope.signed));
  } catch {
    throw new ManifestError('what was signed is not a manifest');
  }
  if (manifest.channel !== channel) {
    throw new ManifestError(`it is signed for ${manifest.channel}, not ${channel}`);
  }
  return manifest;
}

/** The text of MANIFEST, signed with PRIVATE_KEY as KEY_ID, as the release workflows publish it. */
export function signManifest(manifest: Manifest, keyId: string, privateKey: KeyObject): string {
  const signed = JSON.stringify(manifest);
  const signature = sign(null, Buffer.from(signed, 'utf8'), privateKey).toString('base64');
  return `${JSON.stringify({ signed, signatures: [{ keyId, signature }] }, null, 2)}\n`;
}
