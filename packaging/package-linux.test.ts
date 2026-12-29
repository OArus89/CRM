import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as tar from 'tar';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeLinuxPackage, type LinuxPackageInput } from './package-linux.ts';

const MTIME = new Date('2026-03-04T05:06:07Z');
const TOP = 'motoservice-1.2.3-linux-x64';

let root: string;
let input: LinuxPackageInput;

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'motoservice-package-'));
  const files: Record<string, string> = {
    'bundle/bundle.json': JSON.stringify({ version: '1.2.3', platform: 'linux-x64' }),
    'bundle/node/bin/node': 'runtime',
    'bundle/node/LICENSE': 'licence',
    'bundle/server/main.mjs': 'server',
    'bundle/web/index.html': 'web',
    'launcher/launcher.mjs': 'launcher',
  };
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
  input = {
    bundleDir: path.join(root, 'bundle'),
    launcherDir: path.join(root, 'launcher'),
    outDir: path.join(root, 'out'),
    mtime: MTIME,
  };
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

type Entry = { path: string; mode: string; uid?: number; gid?: number; mtime?: number };

async function entriesOf(tarball: string): Promise<Entry[]> {
  const entries: Entry[] = [];
  await tar.t({
    file: tarball,
    onEntry: (entry) => {
      entries.push({
        path: entry.path,
        mode: (entry.mode ?? 0).toString(8),
        uid: entry.uid,
        gid: entry.gid,
        mtime: entry.mtime?.getTime(),
      });
    },
  });
  return entries;
}

describe('writeLinuxPackage', () => {
  it('packs install.sh, the unit, the launcher and the bundle with fixed modes', async () => {
    const tarball = await writeLinuxPackage(input);
    const entries = await entriesOf(tarball);

    expect(path.basename(tarball)).toBe(`${TOP}.tar.gz`);
    expect(entries.map((entry) => [entry.path, entry.mode])).toEqual([
      [`${TOP}/`, '755'],
      [`${TOP}/bundle/`, '755'],
      [`${TOP}/bundle/bundle.json`, '644'],
      [`${TOP}/bundle/node/`, '755'],
      [`${TOP}/bundle/node/LICENSE`, '644'],
      [`${TOP}/bundle/node/bin/`, '755'],
      [`${TOP}/bundle/node/bin/node`, '755'],
      [`${TOP}/bundle/server/`, '755'],
      [`${TOP}/bundle/server/main.mjs`, '644'],
      [`${TOP}/bundle/web/`, '755'],
      [`${TOP}/bundle/web/index.html`, '644'],
      [`${TOP}/install.sh`, '755'],
      [`${TOP}/launcher/`, '755'],
      [`${TOP}/launcher/launcher.mjs`, '644'],
      [`${TOP}/motoservice.service`, '644'],
    ]);
    for (const entry of entries) {
      expect(entry).toMatchObject({ uid: 0, gid: 0, mtime: MTIME.getTime() });
    }
  });

  it('writes the SHA-256 in the format of sha256sum, and the same tarball every time', async () => {
    const tarball = await writeLinuxPackage(input);
    const first = await readFile(tarball);
    const again = await readFile(await writeLinuxPackage(input));
    const digest = createHash('sha256').update(first).digest('hex');

    expect(await readFile(`${tarball}.sha256`, 'utf8')).toBe(`${digest}  ${TOP}.tar.gz\n`);
    expect(again.equals(first)).toBe(true);
  });
});
