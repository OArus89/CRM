import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installId } from './install-id.ts';

let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-install-id-'));
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

describe('installId', () => {
  it('is made at its first use and the same afterwards', async () => {
    const id = await installId(dataDir);

    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await installId(dataDir)).toBe(id);
    expect(await readFile(path.join(dataDir, 'install-id'), 'utf8')).toBe(`${id}\n`);
  });

  it('replaces a file that holds no ID', async () => {
    await writeFile(path.join(dataDir, 'install-id'), 'garbage\n');

    expect(await installId(dataDir)).toMatch(/^[0-9a-f-]{36}$/);
  });
});
