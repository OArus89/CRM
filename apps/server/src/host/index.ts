import { developmentProfile } from './development.ts';
import { linuxProfile } from './linux.ts';
import type { HostProfile } from './profile.ts';

export { replaceFileDurably, syncToDisk } from './durable.ts';
export type { HostProfile } from './profile.ts';

/**
 * The profile for this process, from MOTOSERVICE_PROFILE: `linux` when the launcher starts an
 * installed version, otherwise development.
 */
export function currentHostProfile(env: NodeJS.ProcessEnv = process.env): HostProfile {
  const name = env.MOTOSERVICE_PROFILE || 'development';
  switch (name) {
    case 'development':
      return developmentProfile(env);
    case 'linux':
      return linuxProfile(env);
    default:
      throw new Error(`Unknown MOTOSERVICE_PROFILE ${name}: expected development or linux`);
  }
}
