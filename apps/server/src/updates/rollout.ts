import { createHash } from 'node:crypto';

/**
 * Whether a rollout of PERCENT includes this installation for VERSION (architecture §8):
 * hash(installId, version) mod 100 < percent. Each version draws its own buckets, so the same
 * servers are not always the first.
 */
export function inRollout(installId: string, version: string, percent: number): boolean {
  const digest = createHash('sha256').update(`${installId}\n${version}`).digest();
  return digest.readUInt32BE(0) % 100 < percent;
}
