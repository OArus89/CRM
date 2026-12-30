import { createPublicKey } from 'node:crypto';
import type { Channel, TrustedKey } from './manifest.ts';

/**
 * The public halves of the channel manifest keys (release-process §4), as SPKI DER in base64.
 * The private halves are GitHub Actions secrets: CANARY_MANIFEST_KEY signs canary.json only. The
 * stable key joins with promote.yml; until then a server trusts no stable manifest.
 *
 * To replace a key, add the new one here and let both sign until every server runs a release
 * that knows it; then drop the old one.
 */
const KEYS: readonly { id: string; channel: Channel; spki: string }[] = [
  {
    id: 'canary-1',
    channel: 'canary',
    spki: 'MCowBQYDK2VwAyEAxUebK5yY250o4QUF3nM3WeuY0gJDa+K82zWL7ykyhyY=',
  },
];

export const TRUSTED_KEYS: readonly TrustedKey[] = KEYS.map(({ id, channel, spki }) => ({
  id,
  channel,
  publicKey: createPublicKey({ key: Buffer.from(spki, 'base64'), format: 'der', type: 'spki' }),
}));
