import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { replaceFileDurably } from './durable.ts';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-durable-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('replaceFileDurably', () => {
  it('replaces a file, leaving nothing else behind', async () => {
    const file = path.join(dir, 'state.json');
    await writeFile(file, 'old\n');

    await replaceFileDurably(file, 'new\n');

    expect(await readFile(file, 'utf8')).toBe('new\n');
    expect(await readdir(dir)).toEqual(['state.json']);
  });

  // Windows, where only development runs, has no such modes.
  it.skipIf(process.platform === 'win32')('gives a new file the mode asked for', async () => {
    const file = path.join(dir, 'feed-token');

    await replaceFileDurably(file, 'secret\n', 0o600);

    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });
});
