import { readFileSync } from 'node:fs';
import path from 'node:path';
import { serverConfigSchema } from '../config.ts';
import type { HostProfile } from './profile.ts';

/**
 * The installed server (architecture §6): the launcher starts it under systemd and passes
 * MOTOSERVICE_BUNDLE_DIR (this version's directory under /opt/motoservice/versions/), and may
 * pass MOTOSERVICE_DATA_DIR and MOTOSERVICE_CONFIG.
 */
export function linuxProfile(env: NodeJS.ProcessEnv): HostProfile {
  const bundleDir = env.MOTOSERVICE_BUNDLE_DIR;
  if (!bundleDir) throw new Error('MOTOSERVICE_BUNDLE_DIR is not set: the launcher sets it');
  const configFile = env.MOTOSERVICE_CONFIG || '/etc/motoservice/config.json';
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(configFile, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read the configuration ${configFile}`, { cause: error });
  }
  return {
    name: 'linux',
    dataDir: env.MOTOSERVICE_DATA_DIR || '/var/lib/motoservice',
    webDir: path.join(bundleDir, 'web'),
    appDir: path.join(bundleDir, 'app'),
    config: serverConfigSchema.parse(config),
    updates: { versionsDir: path.dirname(bundleDir), platform: `linux-${process.arch}` },
  };
}
