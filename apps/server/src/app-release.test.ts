import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAppRelease } from './app-release.ts';

let dir: string;
const manifest = {
  versionName: '1.4.0-canary.7',
  versionCode: 10_400_007,
  sha256: createHash('sha256').update('apk!!').digest('hex'),
  size: 5,
};

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-app-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('readAppRelease', () => {
  it('is null for a bundle without the app', async () => {
    expect(await readAppRelease(path.join(dir, 'app'))).toBeNull();
  });

  it('reads app.json and finds the APK beside it', async () => {
    await writeFile(path.join(dir, 'app.json'), JSON.stringify({ ...manifest, addedLater: true }));
    await writeFile(path.join(dir, 'motoservice.apk'), 'apk!!');

    expect(await readAppRelease(dir)).toEqual({
      ...manifest,
      file: path.join(dir, 'motoservice.apk'),
    });
  });

  it('refuses a broken bundle, so that the launcher rolls it back', async () => {
    await writeFile(path.join(dir, 'motoservice.apk'), 'apk!!');
    const broken = [
      '{',
      JSON.stringify({ ...manifest, versionName: '1.4.0"; x=1' }),
      JSON.stringify({ ...manifest, versionCode: 0 }),
      JSON.stringify({ ...manifest, size: 6 }),
      // The same size, other bytes.
      JSON.stringify({ ...manifest, sha256: createHash('sha256').update('apk??').digest('hex') }),
    ];
    for (const text of broken) {
      await writeFile(path.join(dir, 'app.json'), text);
      await expect(readAppRelease(dir), text).rejects.toThrow();
    }
  });

  it('refuses app.json without its APK', async () => {
    await writeFile(path.join(dir, 'app.json'), JSON.stringify(manifest));

    await expect(readAppRelease(dir)).rejects.toThrow(/ENOENT/);
  });
});
