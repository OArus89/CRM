import type * as FsPromises from 'node:fs/promises';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as tar from 'tar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The second rename of a staging (the new copy into place) fails when FAIL_INTO_PLACE is set.
const control = vi.hoisted(() => ({ failIntoPlace: false }));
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
  };
});

const { stageRelease } = await import('./stage.ts');

let root: string;
let versionsDir: string;
let tarball: string;

beforeEach(async () => {
  control.failIntoPlace = false;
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

  it('puts the copy that was there back when the new one cannot take its place', async () => {
    control.failIntoPlace = true;

    await expect(stageRelease(versionsDir, tarball, '1.1.0', 'linux-x64')).rejects.toThrow('EXDEV');

    expect(await readFile(path.join(versionsDir, '1.1.0', 'bundle.json'), 'utf8')).toBe(
      'the copy staged before',
    );
    expect(await readdir(versionsDir)).toEqual(['1.1.0']);
  });
});
