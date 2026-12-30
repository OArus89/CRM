// The release workflows' manifest writer (release-process §4–5): prints a signed channel manifest
// for one release tarball. The private key, as PKCS#8 PEM, comes from MANIFEST_KEY. It must be the
// private half of a key the servers trust for the channel, or every server would refuse what it
// signs, so that is checked first.
//   MANIFEST_KEY=… node apps/server/src/updates/sign-manifest.ts --channel canary \
//     --version 0.1.0-canary.1 --platform linux-x64 --file dist/….tar.gz --url https://…
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { TRUSTED_KEYS } from './keys.ts';
import {
  manifestSchema,
  signManifest,
  verifyManifest,
  type Channel,
  type TrustedKey,
} from './manifest.ts';

export type SignInput = {
  readonly channel: Channel;
  readonly version: string;
  readonly platform: string;
  /** The tarball's bytes, which give its size and SHA-256. */
  readonly tarball: Buffer;
  /** Where the servers download it: for the github feed, the asset's address in the GitHub API. */
  readonly url: string;
  readonly rolloutPercent: number;
  /** When it is signed, in ms since the epoch: servers refuse one older than one they have seen. */
  readonly issuedAt: number;
  /** The release notes for the owner, in Russian ("what's new"), for stable releases. */
  readonly notes: string;
  /** PKCS#8 PEM. */
  readonly privateKey: string;
  readonly keys: readonly TrustedKey[];
};

/** The manifest's text, signed by the trusted key whose private half PRIVATE_KEY is. */
export function writeSignedManifest(input: SignInput): string {
  const privateKey = createPrivateKey(input.privateKey);
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  const key = input.keys.find(
    ({ channel, publicKey }) =>
      channel === input.channel && publicKey.export({ format: 'der', type: 'spki' }).equals(spki),
  );
  if (key === undefined) {
    throw new Error(`the key given is none the servers trust for the ${input.channel} channel`);
  }
  const manifest = manifestSchema.parse({
    format: 1,
    channel: input.channel,
    issuedAt: input.issuedAt,
    version: input.version,
    rolloutPercent: input.rolloutPercent,
    paused: false,
    notes: input.notes,
    platforms: {
      [input.platform]: {
        url: input.url,
        size: input.tarball.length,
        sha256: createHash('sha256').update(input.tarball).digest('hex'),
      },
    },
  });
  const text = signManifest(manifest, key.id, privateKey);
  verifyManifest(text, input.channel, input.keys);
  return text;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      channel: { type: 'string' },
      version: { type: 'string' },
      platform: { type: 'string' },
      file: { type: 'string' },
      url: { type: 'string' },
      'rollout-percent': { type: 'string', default: '100' },
      'notes-file': { type: 'string' },
    },
  });
  const { channel, version, platform, file, url } = values;
  if (channel !== 'canary' && channel !== 'stable') throw new Error('--channel: canary or stable');
  if (!version || !platform || !file || !url) {
    throw new Error('--version, --platform, --file and --url are required');
  }
  const privateKey = process.env.MANIFEST_KEY;
  if (!privateKey) throw new Error('MANIFEST_KEY is not set');
  process.stdout.write(
    writeSignedManifest({
      channel,
      version,
      platform,
      tarball: await readFile(file),
      url,
      rolloutPercent: Number(values['rollout-percent']),
      issuedAt: Date.now(),
      notes: values['notes-file'] === undefined ? '' : await readFile(values['notes-file'], 'utf8'),
      privateKey,
      keys: TRUSTED_KEYS,
    }),
  );
}
