import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addApp, hasSigningBlock } from './app-bundle.ts';
import { fakeApkDir, fakeSignedApk } from './fake-apk.ts';

let dir: string;
const apk = fakeSignedApk('the release APK');

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-app-bundle-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('hasSigningBlock', () => {
  it('finds the block before the central directory, and nothing in an unsigned file', () => {
    expect(hasSigningBlock(apk)).toBe(true);
    expect(hasSigningBlock(Buffer.from('app-release-unsigned.apk, more or less'))).toBe(false);
    expect(hasSigningBlock(Buffer.alloc(0))).toBe(false);
  });
});

describe('addApp', () => {
  it('copies the APK and describes it in app.json', async () => {
    await fakeApkDir(path.join(dir, 'release'), '1.4.0-canary.7', 10_400_007, apk);

    const manifest = await addApp(
      path.join(dir, 'release'),
      path.join(dir, 'app'),
      '1.4.0-canary.7',
    );

    const expected = {
      versionName: '1.4.0-canary.7',
      versionCode: 10_400_007,
      sha256: createHash('sha256').update(apk).digest('hex'),
      size: apk.length,
    };
    expect(manifest).toEqual(expected);
    expect(JSON.parse(await readFile(path.join(dir, 'app', 'app.json'), 'utf8'))).toEqual(expected);
    expect((await readFile(path.join(dir, 'app', 'motoservice.apk'))).equals(apk)).toBe(true);
  });

  it('refuses the app of another release', async () => {
    await fakeApkDir(path.join(dir, 'release'), '1.4.0-canary.6', 10_400_006, apk);

    await expect(
      addApp(path.join(dir, 'release'), path.join(dir, 'app'), '1.4.0-canary.7'),
    ).rejects.toThrow(/1\.4\.0-canary\.6, not 1\.4\.0-canary\.7/);
  });

  it('refuses an unsigned APK', async () => {
    await fakeApkDir(path.join(dir, 'release'), '1.4.0', 10_400_999, Buffer.from('unsigned'));

    await expect(addApp(path.join(dir, 'release'), path.join(dir, 'app'), '1.4.0')).rejects.toThrow(
      /not signed/,
    );
  });

  it('refuses split APKs and files outside the directory', async () => {
    const release = path.join(dir, 'release');
    await fakeApkDir(release, '1.4.0', 10_400_999, apk);
    const metadataFile = path.join(release, 'output-metadata.json');
    const metadata = JSON.parse(await readFile(metadataFile, 'utf8')) as { elements: object[] };
    const [element] = metadata.elements;

    for (const elements of [
      [element, element],
      [{ ...element, outputFile: '../app-release.apk' }],
    ]) {
      await writeFile(metadataFile, JSON.stringify({ ...metadata, elements }));
      await expect(addApp(release, path.join(dir, 'app'), '1.4.0')).rejects.toThrow();
    }
  });
});
