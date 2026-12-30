import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepareSetupCode, SETUP_CODE_FILE } from './setup-code.ts';

const CODE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
/** Whether the setup is open: not done yet. */
const OPEN = true;
const DONE = false;

let dataDir: string;
let file: string;

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-setup-code-'));
  file = path.join(dataDir, SETUP_CODE_FILE);
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

describe('prepareSetupCode', () => {
  it('makes a code for a server whose setup is not done, and keeps it through restarts', async () => {
    const first = await prepareSetupCode(dataDir, OPEN);

    expect(first?.code).toMatch(CODE);
    expect(await readFile(file, 'utf8')).toBe(`${first?.code}\n`);
    expect((await prepareSetupCode(dataDir, OPEN))?.code).toBe(first?.code);
    // Written through a temporary file, which is gone.
    expect(await readdir(dataDir)).toEqual([SETUP_CODE_FILE]);
  });

  it('replaces a file that holds no code', async () => {
    await writeFile(file, 'garbage\n');

    const setup = await prepareSetupCode(dataDir, OPEN);

    expect(setup?.code).toMatch(CODE);
    expect(await readFile(file, 'utf8')).toBe(`${setup?.code}\n`);
  });

  it('forgets the code once it is spent', async () => {
    const setup = await prepareSetupCode(dataDir, OPEN);

    await setup?.spend();
    await setup?.spend();

    expect(await readdir(dataDir)).toEqual([]);
  });

  it('gives a server whose setup is done no code, and removes one left behind', async () => {
    await writeFile(file, '7KQ4-M2XD-9H3B\n');

    expect(await prepareSetupCode(dataDir, DONE)).toBeUndefined();
    expect(await readdir(dataDir)).toEqual([]);
  });
});
