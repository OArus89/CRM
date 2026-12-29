import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentHostProfile } from './index.ts';

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-host-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('currentHostProfile', () => {
  it('is the development profile by default', () => {
    const profile = currentHostProfile({ MOTOSERVICE_HTTPS_PORT: '9443' });

    expect(profile.name).toBe('development');
    expect(profile.config).toMatchObject({
      httpsPort: 9443,
      bootstrapPort: 8088,
      channel: 'stable',
    });
  });

  it('reads the installed configuration under the linux profile', async () => {
    const configFile = path.join(dir, 'config.json');
    await writeFile(
      configFile,
      JSON.stringify({ listen: '192.168.1.236', channel: 'canary', addedLater: true }),
    );

    const profile = currentHostProfile({
      MOTOSERVICE_PROFILE: 'linux',
      MOTOSERVICE_BUNDLE_DIR: path.join(dir, 'versions', '1.4.0'),
      MOTOSERVICE_DATA_DIR: path.join(dir, 'data'),
      MOTOSERVICE_CONFIG: configFile,
    });

    expect(profile).toEqual({
      name: 'linux',
      dataDir: path.join(dir, 'data'),
      webDir: path.join(dir, 'versions', '1.4.0', 'web'),
      config: { httpsPort: 8443, bootstrapPort: 8088, listen: '192.168.1.236', channel: 'canary' },
    });
  });

  it('needs the bundle directory under the linux profile', () => {
    expect(() => currentHostProfile({ MOTOSERVICE_PROFILE: 'linux' })).toThrow(
      'MOTOSERVICE_BUNDLE_DIR',
    );
  });

  it('names the configuration file it cannot read', () => {
    const missing = path.join(dir, 'missing.json');

    expect(() =>
      currentHostProfile({
        MOTOSERVICE_PROFILE: 'linux',
        MOTOSERVICE_BUNDLE_DIR: dir,
        MOTOSERVICE_CONFIG: missing,
      }),
    ).toThrow(missing);
  });

  it('refuses an unknown profile instead of falling back to development', () => {
    expect(() => currentHostProfile({ MOTOSERVICE_PROFILE: 'Linux' })).toThrow('Linux');
  });
});
