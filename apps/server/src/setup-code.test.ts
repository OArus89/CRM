import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepareSetupCode, SETUP_CODE_FILE } from './setup-code.ts';

const CODE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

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
  it('makes a code for a server that is not set up, and keeps it through restarts', async () => {
    const first = await prepareSetupCode(dataDir, false);

    expect(first?.code).toMatch(CODE);
    expect(await readFile(file, 'utf8')).toBe(`${first?.code}\n`);
    expect((await prepareSetupCode(dataDir, false))?.code).toBe(first?.code);
    // Written through a temporary file, which is gone.
    expect(await readdir(dataDir)).toEqual([SETUP_CODE_FILE]);
  });

  it('replaces a file that holds no code', async () => {
    await writeFile(file, 'garbage\n');

    const setup = await prepareSetupCode(dataDir, false);

    expect(setup?.code).toMatch(CODE);
    expect(await readFile(file, 'utf8')).toBe(`${setup?.code}\n`);
  });

  it('forgets the code once it is spent', async () => {
    const setup = await prepareSetupCode(dataDir, false);

    await setup?.spend();
    await setup?.spend();

    expect(await readdir(dataDir)).toEqual([]);
  });

  it('gives a server that is set up no code, and removes one its setup left behind', async () => {
    await writeFile(file, '7KQ4-M2XD-9H3B\n');

    expect(await prepareSetupCode(dataDir, true)).toBeUndefined();
    expect(await readdir(dataDir)).toEqual([]);
  });
});
