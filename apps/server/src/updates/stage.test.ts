import type * as FsPromises from 'node:fs/promises';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as tar from 'tar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Moving the new copy into place fails when failIntoPlace is set; removing the old one when
// failRemoval is.
const control = vi.hoisted(() => ({ failIntoPlace: false, failRemoval: false }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      if (control.failIntoPlace && path.basename(from).startsWith('.staging-')) {
        throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
      }
      return actual.rename(from, to);
    },
    rm: async (target: string, options?: Parameters<typeof actual.rm>[1]) => {
      if (control.failRemoval && path.basename(target).startsWith('.retired-')) {
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      }
      return actual.rm(target, options);
    },
  };
});

const { stageRelease } = await import('./stage.ts');

let root: string;
let versionsDir: string;
let tarball: string;

beforeEach(async () => {
  control.failIntoPlace = false;
  control.failRemoval = false;
  root = await mkdtemp(path.join(os.tmpdir(), 'motoservice-stage-'));
  versionsDir = path.join(root, 'versions');
  const top = path.join(root, 'release', 'motoservice-1.1.0-linux-x64');
  for (const [name, content] of Object.entries({
    'bundle/bundle.json': JSON.stringify({ version: '1.1.0', platform: 'linux-x64' }),
    'bundle/node/bin/node': 'node',
    'bundle/server/main.mjs': '',
  })) {
    await mkdir(path.dirname(path.join(top, name)), { recursive: true });
    await writeFile(path.join(top, name), content);
  }
  await mkdir(path.join(versionsDir, '1.1.0'), { recursive: true });
  await writeFile(path.join(versionsDir, '1.1.0', 'bundle.json'), 'the copy staged before');
  tarball = path.join(root, 'release.tar.gz');
  await tar.c({ gzip: true, file: tarball, cwd: path.join(root, 'release') }, [
    'motoservice-1.1.0-linux-x64',
  ]);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('stageRelease', () => {
  it('replaces a copy of the version already there', async () => {
    await stageRelease(versionsDir, tarball, '1.1.0', 'linux-x64');

    expect(
      JSON.parse(await readFile(path.join(versionsDir, '1.1.0', 'bundle.json'), 'utf8')),
    ).toEqual({ version: '1.1.0', platform: 'linux-x64' });
    expect(await readdir(versionsDir)).toEqual(['1.1.0']);
  });

  it('counts as staged once the new copy is in place, even when the old one fails to go', async () => {
    control.failRemoval = true;

    await stageRelease(versionsDir, tarball, '1.1.0', 'linux-x64');

    expect(
      JSON.parse(await readFile(path.join(versionsDir, '1.1.0', 'bundle.json'), 'utf8')),
    ).toEqual({ version: '1.1.0', platform: 'linux-x64' });
  });

  it('puts the copy that was there back when the new one cannot take its place', async () => {
    control.failIntoPlace = true;

    await expect(stageRelease(versionsDir, tarball, '1.1.0', 'linux-x64')).rejects.toThrow('EXDEV');

    expect(await readFile(path.join(versionsDir, '1.1.0', 'bundle.json'), 'utf8')).toBe(
      'the copy staged before',
    );
    expect(await readdir(versionsDir)).toEqual(['1.1.0']);
  });
});
