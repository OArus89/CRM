import { developmentProfile } from './development.ts';
import type { HostProfile } from './profile.ts';

export type { HostProfile } from './profile.ts';

/** The profile for this process. The Linux production profile arrives with the bundle (#5). */
export function currentHostProfile(): HostProfile {
  return developmentProfile();
}
