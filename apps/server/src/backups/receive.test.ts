import {
  applyMigrations,
  loadMigrations,
  MIGRATIONS_DIR,
  openDatabase,
  planMigrations,
  type Sqlite,
} from '@motoservice/db';
import { createReadStream, rmSync, statSync, writeFileSync } from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import * as tar from 'tar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATABASE_FILE } from '../database/open.ts';
import { createBackup } from './create.ts';
import { BACKUPS_DIR } from './manifest.ts';
import { adopt, receive, ReceiveRefusal, whenIdle } from './receive.ts';

/** Whether each write to a file fails, as on a disk that fills meanwhile. */
const failing = vi.hoisted(() => ({ writes: false }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const file = await actual.open(...args);
      if (!failing.writes) return file;
      const full = Object.assign(new Error('ENOSPC: no space left on device, write'), {
        code: 'ENOSPC',
        syscall: 'write',
      });
      return {
        write: () => Promise.reject(full),
        sync: () => file.sync(),
        close: () => file.close(),
      };
    },
  };
});

const MIGRATIONS = loadMigrations(MIGRATIONS_DIR);
const NOW = Date.UTC(2026, 11, 31, 8, 15, 0);
const MIB = 1024 * 1024;
/** Longer than any test waits between two pieces of a file. */
const IDLE_MS = 60_000;

/** The data folder of the server that made the backups, and the backups folder of the new one. */
let oldDataDir: string;
let backupsDir: string;
let db: Sqlite;

beforeEach(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motoservice-receive-'));
  oldDataDir = path.join(root, 'old');
  backupsDir = path.join(root, 'new', BACKUPS_DIR);
  await mkdir(oldDataDir);
  db = openDatabase(path.join(oldDataDir, DATABASE_FILE));
  applyMigrations(db, planMigrations(db, MIGRATIONS), NOW);
  db.prepare(
    'INSERT INTO workshops (id, name, timezone, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('w1', 'Synthetic Workshop', 'Europe/Moscow', 'RUB', NOW, NOW);
  // Its owner, who chose a password: the setup is done (isSetUp).
  db.prepare(
    "INSERT INTO users (id, workshop_id, login, display_name, password_hash, created_at, updated_at) VALUES ('u1', 'w1', 'owner', 'Synthetic Owner', 'not a real hash', ?, ?)",
  ).run(NOW, NOW);
  await mkdir(path.join(oldDataDir, 'tls', 'ca'), { recursive: true });
  await writeFile(path.join(oldDataDir, 'tls', 'ca', 'ca.key'), 'not a real key\n', {
    mode: 0o600,
  });
});

afterEach(async () => {
  failing.writes = false;
  if (db.open) db.close();
  await rm(path.dirname(oldDataDir), { recursive: true, force: true });
});

let madeSoFar = 0;

/** A backup the old server makes at NOW, taken out of its backups folder, as a PC keeps it. */
async function made(now = NOW): Promise<string> {
  const { file } = await createBackup({ db, dataDir: oldDataDir, appVersion: '0.1.0-test', now });
  madeSoFar += 1;
  const kept = path.join(path.dirname(oldDataDir), `pc-${madeSoFar}`, path.basename(file));
  await mkdir(path.dirname(kept));
  await copyFile(file, kept);
  await rm(file);
  return kept;
}

function quietLog() {
  return { warn: vi.fn<(message: string) => void>() };
}

/** Free bytes as FREE says, one reading after another; the last stands after. */
function disk(...free: number[]) {
  let reading = 0;
  return {
    freeBytes: () => Promise.resolve(free[Math.min(reading++, free.length - 1)] ?? Infinity),
    margin: MIB,
  };
}

/** Sends FILE in, as a PC uploads it, then checks it and names it, and removes what it arrived in. */
async function upload(
  file: string,
  options: { log?: ReturnType<typeof quietLog>; free?: number[] } = {},
) {
  const { size } = await stat(file);
  const space = disk(...(options.free ?? [Infinity]));
  const arrived = await receive(createReadStream(file), {
    backupsDir,
    size,
    idleMs: IDLE_MS,
    ...space,
  });
  try {
    return await adopt(arrived, {
      backupsDir,
      migrations: MIGRATIONS,
      ...space,
      log: options.log ?? quietLog(),
    });
  } finally {
    await rm(arrived.folder, { recursive: true, force: true });
  }
}

/** The backup FILE, unpacked, changed by CHANGE, and packed again, its manifest first. */
async function tamper(file: string, change: (dir: string) => Promise<void>): Promise<string> {
  const dir = await mkdtemp(path.join(path.dirname(oldDataDir), 'tamper-'));
  await tar.x({ file, cwd: dir });
  await change(dir);
  const entries = (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
    )
    .sort((a, b) => (a === 'manifest.json' ? -1 : b === 'manifest.json' ? 1 : a.localeCompare(b)));
  const out = path.join(path.dirname(oldDataDir), `tampered-${path.basename(dir)}.tar.gz`);
  await tar.c({ file: out, cwd: dir, gzip: true, portable: true }, entries);
  return out;
}

/** The backup FILE with the time in its manifest set to CREATED_AT. */
function retimed(file: string, createdAt: number): Promise<string> {
  return tamper(file, async (dir) => {
    const manifest = path.join(dir, 'manifest.json');
    const parsed = JSON.parse(await readFile(manifest, 'utf8')) as { createdAt: number };
    await writeFile(manifest, JSON.stringify({ ...parsed, createdAt }));
  });
}

async function refusalOf(taking: Promise<unknown>): Promise<ReceiveRefusal> {
  const error = await taking.then(
    () => undefined,
    (failure: unknown) => failure,
  );
  if (!(error instanceof ReceiveRefusal)) throw new Error(`Not refused: ${String(error)}`);
  return error;
}

async function reasonOf(taking: Promise<unknown>): Promise<string> {
  return (await refusalOf(taking)).reason;
}

/** What the backups folder holds. */
async function names(): Promise<string[]> {
  return (await readdir(backupsDir)).sort();
}

/** Whether the file system keeps Unix permission bits; Windows doesn't. */
function keepsPermissionBits(dir: string): boolean {
  const probe = path.join(dir, 'mode-probe');
  writeFileSync(probe, '', { mode: 0o600 });
  const kept = (statSync(probe).mode & 0o777) === 0o600;
  rmSync(probe);
  return kept;
}

// Each test makes backups, unpacks them and checks their databases, as the server does.
describe('taking in a backup sent to the server', { timeout: 30_000 }, () => {
  it('names a backup another server made as that server did, and leaves nothing else', async () => {
    const file = await made();
    const name = path.basename(file);

    expect(await upload(file)).toEqual({ name, createdAt: NOW });

    expect(await names()).toEqual([name]);
    expect(await readFile(path.join(backupsDir, name))).toEqual(await readFile(file));
    // As a backup the server makes: it holds the CA's key.
    if (keepsPermissionBits(backupsDir)) {
      expect(statSync(path.join(backupsDir, name)).mode & 0o777).toBe(0o600);
    }
  });

  it('refuses what is no backup, and one cut short, and leaves nothing', async () => {
    const junk = path.join(path.dirname(oldDataDir), 'notes.tar.gz');
    await writeFile(junk, 'not a backup at all');
    const file = await made();
    const cut = path.join(path.dirname(oldDataDir), 'cut.tar.gz');
    const whole = await readFile(file);
    await writeFile(cut, whole.subarray(0, Math.floor(whole.length / 2)));
    const empty = path.join(path.dirname(oldDataDir), 'empty.tar.gz');
    await writeFile(empty, '');

    expect(await reasonOf(upload(junk))).toBe('damaged');
    expect(await reasonOf(upload(cut))).toBe('damaged');
    expect(await reasonOf(upload(empty))).toBe('damaged');
    expect(await names()).toEqual([]);
  });

  it('refuses a backup that fails its check, such as one changed since it was made', async () => {
    const changed = await tamper(await made(), (dir) =>
      writeFile(path.join(dir, 'tls', 'ca', 'ca.key'), 'another key\n'),
    );

    expect(await reasonOf(upload(changed))).toBe('damaged');
    expect(await names()).toEqual([]);
  });

  it('refuses a backup a newer server made, whose database this one cannot open', async () => {
    const newer = await tamper(await made(), async (dir) => {
      const manifest = path.join(dir, 'manifest.json');
      const parsed = JSON.parse(await readFile(manifest, 'utf8')) as { schemaVersion: number };
      await writeFile(
        manifest,
        JSON.stringify({ ...parsed, schemaVersion: MIGRATIONS.length + 1 }),
      );
    });

    expect(await reasonOf(upload(newer))).toBe('too-new');
    expect(await names()).toEqual([]);
  });

  it('unpacks only what its manifest lists, so that a backup made to fill the disk cannot', async () => {
    const stuffed = await tamper(await made(), (dir) =>
      writeFile(path.join(dir, 'tls', 'stuffing.bin'), Buffer.alloc(2 * MIB, 1)),
    );

    const refusal = await refusalOf(upload(stuffed));

    expect(refusal.reason).toBe('damaged');
    expect(refusal.message).toBe("it holds tls/stuffing.bin, which its manifest doesn't list");
    expect(await names()).toEqual([]);
  });

  it('refuses a backup made before the setup, which no restore would take', async () => {
    db.prepare('UPDATE users SET must_change_password = 1').run();

    expect(await reasonOf(upload(await made()))).toBe('before-setup');
    expect(await names()).toEqual([]);
  });

  it.each([
    ['past what a date can hold', 9e15],
    ['past the year 9999', Date.UTC(10_000, 0, 1)],
  ])('refuses a manifest whose time names no backup: %s', async (_case, createdAt) => {
    expect(await reasonOf(upload(await retimed(await made(), createdAt)))).toBe('damaged');
    expect(await names()).toEqual([]);
  });

  it('keeps the backup of that name when it is the same file', async () => {
    const file = await made();
    const { name } = await upload(file);
    const before = await stat(path.join(backupsDir, name));

    expect(await upload(file)).toEqual({ name, createdAt: NOW });
    expect(await names()).toEqual([name]);
    expect((await stat(path.join(backupsDir, name))).mtimeMs).toBe(before.mtimeMs);
  });

  it('replaces a backup of that name that fails its check, as a copy kept elsewhere brings it back', async () => {
    const file = await made();
    const name = path.basename(file);
    await mkdir(backupsDir, { recursive: true });
    const whole = await readFile(file);
    await writeFile(path.join(backupsDir, name), whole.subarray(0, whole.length - 100));
    const log = quietLog();

    expect(await upload(file, { log })).toEqual({ name, createdAt: NOW });

    expect(await names()).toEqual([name]);
    expect(await readFile(path.join(backupsDir, name))).toEqual(whole);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringMatching(
        new RegExp(`^The backup ${name.replaceAll('.', '\\.')} fails its check`),
      ),
    );
  });

  it('refuses a backup when another of that name passes its check, and keeps that one', async () => {
    const first = await made();
    const name = path.basename(first);
    await mkdir(backupsDir, { recursive: true });
    await copyFile(first, path.join(backupsDir, name));
    db.prepare('UPDATE workshops SET name = ?').run('Another Synthetic Workshop');
    const other = await made();

    expect(await reasonOf(upload(other))).toBe('exists');

    expect(await names()).toEqual([name]);
    expect(await readFile(path.join(backupsDir, name))).toEqual(await readFile(first));
  });

  it('takes nothing in without room for it and the margin, and reads none of it', async () => {
    const file = await made();
    const { size } = await stat(file);
    const source = createReadStream(file);

    expect(
      await reasonOf(
        receive(source, { backupsDir, size, idleMs: IDLE_MS, ...disk(size + MIB - 1) }),
      ),
    ).toBe('no-space');

    expect(source.bytesRead).toBe(0);
    expect(source.destroyed).toBe(false);
    expect(await names()).toEqual([]);
    source.destroy();
  });

  it('checks a backup only with room to unpack it and the margin, and leaves nothing', async () => {
    const file = await made();
    const { size } = await stat(file);

    // Room for the archive, not for what it unpacks to.
    expect(await reasonOf(upload(file, { free: [size + MIB, MIB] }))).toBe('no-space');
    expect(await names()).toEqual([]);
  });

  it('says the disk is full when it fills as the backup is written, leaves the sender be, and leaves nothing', async () => {
    const file = await made();
    const { size } = await stat(file);
    const source = createReadStream(file);
    failing.writes = true;

    expect(
      await reasonOf(receive(source, { backupsDir, size, idleMs: IDLE_MS, ...disk(Infinity) })),
    ).toBe('no-space');

    // Still open, so that the PC that sends it can be answered.
    expect(source.destroyed).toBe(false);
    failing.writes = false;
    expect(await names()).toEqual([]);
    source.destroy();
  });

  it('waits for a file that arrives slowly, as long as no pause in it is too long', async () => {
    const slow = new PassThrough();
    const receiving = receive(slow, { backupsDir, size: 10 * 100, idleMs: 300, ...disk(Infinity) });
    // A second in all, more than three times the longest pause it may have.
    for (let piece = 0; piece < 10; piece += 1) {
      slow.write(Buffer.alloc(100, piece));
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    slow.end();

    const arrived = await receiving;

    expect(arrived.size).toBe(1000);
    await rm(arrived.folder, { recursive: true, force: true });
  });

  it('gives up on a file that stops arriving, as from a PC gone without a word, and leaves nothing', async () => {
    const silent = new PassThrough();
    const receiving = receive(silent, { backupsDir, size: 1000, idleMs: 50, ...disk(Infinity) });
    silent.write(Buffer.alloc(400, 1));

    const refusal = await refusalOf(receiving);

    expect(refusal.reason).toBe('incomplete');
    expect(refusal.message).toMatch(/nothing of it arrived for 0\.05 s$/);
    expect(silent.destroyed).toBe(true);
    expect(await names()).toEqual([]);
  });

  it('lets what is waiting when the idle timer fires in first, as after the server was busy', () => {
    vi.useFakeTimers();
    try {
      const waited = new PassThrough();
      const gone = new PassThrough();
      gone.on('error', () => undefined);
      const arriving = whenIdle(waited, 1000);
      const silent = whenIdle(gone, 1000);

      vi.advanceTimersByTime(1000);
      // Bytes read in the same turn: the wait for them is over.
      arriving.cancel();
      vi.runAllTimers();

      expect(waited.destroyed).toBe(false);
      expect(gone.destroyed).toBe(true);
      silent.cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops at a connection that breaks off, or a file that ends short of its size, and leaves nothing', async () => {
    const broken = new PassThrough();
    const receiving = receive(broken, {
      backupsDir,
      size: 1000,
      idleMs: IDLE_MS,
      ...disk(Infinity),
    });
    broken.write(Buffer.alloc(400, 1));
    broken.destroy(Object.assign(new Error('aborted'), { code: 'ECONNRESET' }));

    expect(await reasonOf(receiving)).toBe('incomplete');
    expect(
      await reasonOf(
        receive(Readable.from([Buffer.alloc(400, 1)]), {
          backupsDir,
          size: 1000,
          idleMs: IDLE_MS,
          ...disk(Infinity),
        }),
      ),
    ).toBe('incomplete');
    expect(await names()).toEqual([]);
  });
});
