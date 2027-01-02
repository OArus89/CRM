import { carryOverOf } from '@motoservice/api';
import {
  applyMigrations,
  closeDatabase,
  integrityProblems,
  loadMigrations,
  MIGRATIONS_DIR,
  openDatabase,
  planMigrations,
  type Sqlite,
} from '@motoservice/db';
import { createHash } from 'node:crypto';
import { existsSync, rmSync, statSync, writeFileSync, type PathLike } from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import { copyFile, link, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as tar from 'tar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANGES_FILE, COPIES_DIR } from '../database/changes.ts';
import { DATABASE_FILE, openServiceDatabase } from '../database/open.ts';
import { createBackup } from './create.ts';
import { BackupError, BACKUPS_DIR, manifestSchema, parseManifest } from './manifest.ts';
import {
  concludeRestoreAtStart,
  finishRestoreAtStart,
  forgetRestore,
  readCarryOver,
  readRestoreResult,
  recordRestored,
  requestRestore,
  RESTORE_FILE,
  RESTORE_RESULT_FILE,
  RestoreRefusal,
  RestoreUnderWay,
  resumeRestore,
  type ResumedRestore,
} from './restore.ts';
import { MAX_PROBLEMS, readManifest, unpackBackup, verifyBackup } from './verify.ts';

/**
 * Failures to inject: how many renames onto a path fail, as a removed drive would make them fail,
 * and the files removed just before a link to them is made.
 */
const failing = vi.hoisted(() => ({
  renames: new Map<string, number>(),
  removedBeforeLink: new Set<string>(),
  /** How many renames succeed before every one fails, as once the power goes; all, if undefined. */
  renamesLeft: undefined as number | undefined,
  /** The error of a rename RENAMES fails: an I/O error, unless a test says otherwise. */
  renameCode: 'EIO',
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  const failure = (message: string, code: string) =>
    Promise.reject(Object.assign(new Error(`${code}: ${message}`), { code }));
  return {
    ...actual,
    rename: (from: PathLike, to: PathLike) => {
      if (failing.renamesLeft !== undefined) {
        if (failing.renamesLeft === 0) return failure(`i/o error, rename to ${String(to)}`, 'EIO');
        failing.renamesLeft -= 1;
      }
      const left = failing.renames.get(String(to)) ?? 0;
      if (left === 0) return actual.rename(from, to);
      failing.renames.set(String(to), left - 1);
      return failure(`rename to ${String(to)}`, failing.renameCode);
    },
    link: (from: PathLike, to: PathLike) =>
      failing.removedBeforeLink.has(String(from))
        ? failure(`no such file or directory, link ${String(from)}`, 'ENOENT')
        : actual.link(from, to),
  };
});

const MIGRATIONS = loadMigrations(MIGRATIONS_DIR);

/** What no test expects to fail: it fails the test. */
function unexpected(error: unknown): never {
  throw error;
}

/** What a database that can't be read passes on to a restore: nothing. */
const CARRIES_NOTHING = {
  revokedDevices: [],
  deactivatedUsers: [],
  requestingDevice: null,
  accounts: null,
};
/** The accounts of the database each test starts with: its workshop, and its owner. */
const ACCOUNTS = {
  workshopId: 'w1',
  users: [
    {
      id: 'u1',
      login: 'owner',
      passwordHash: 'not a real hash',
      mustChangePassword: false,
      active: true,
      setIds: ['owner-set'],
    },
  ],
  sets: [{ id: 'owner-set', preset: 'owner', permissions: [] }],
};
const NOW = Date.UTC(2026, 11, 31, 8, 15, 0);
const PHOTO = Buffer.alloc(70_000, 7);
const MIB = 1024 * 1024;

let dataDir: string;
let db: Sqlite;

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-backup-'));
  db = openDatabase(path.join(dataDir, DATABASE_FILE));
  applyMigrations(db, planMigrations(db, MIGRATIONS), NOW);
  db.prepare(
    'INSERT INTO workshops (id, name, timezone, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('w1', 'Synthetic Workshop', 'Europe/Moscow', 'RUB', NOW, NOW);
  // Its owner, who chose a password: the setup is done (isSetUp).
  db.prepare(
    "INSERT INTO users (id, workshop_id, login, display_name, password_hash, created_at, updated_at) VALUES ('u1', 'w1', 'owner', 'Synthetic Owner', 'not a real hash', ?, ?)",
  ).run(NOW, NOW);
  // With the owner preset, as the setup gives it.
  db.prepare(
    "INSERT INTO permission_sets (id, workshop_id, preset, created_at, updated_at) VALUES ('owner-set', 'w1', 'owner', ?, ?)",
  ).run(NOW, NOW);
  db.prepare(
    "INSERT INTO user_permission_sets (workshop_id, user_id, permission_set_id) VALUES ('w1', 'u1', 'owner-set')",
  ).run();
  await mkdir(path.join(dataDir, 'tls', 'ca'), { recursive: true });
  await writeFile(path.join(dataDir, 'tls', 'ca', 'ca.key'), 'not a real key\n', { mode: 0o600 });
  await writeFile(path.join(dataDir, 'tls', 'server.crt'), 'not a real certificate\n');
  await mkdir(path.join(dataDir, 'attachments', 'ab'), { recursive: true });
  await writeFile(path.join(dataDir, 'attachments', 'ab', 'photo.jpg'), PHOTO);
  // What a backup leaves out: the server's own files beside the data.
  await writeFile(path.join(dataDir, 'install-id'), 'not a real install ID\n');
});

afterEach(async () => {
  failing.renames.clear();
  failing.removedBeforeLink.clear();
  failing.renamesLeft = undefined;
  failing.renameCode = 'EIO';
  if (db.open) db.close();
  await rm(dataDir, { recursive: true, force: true });
});

function backup(now = NOW) {
  return createBackup({ db, dataDir, appVersion: '0.1.0-test', now });
}

/**
 * Asks, in the data folder INTO, for the backup NAME in its backups/ to be restored, on a disk with
 * FREE bytes free, which must leave a MiB once it is unpacked.
 */
function ask(name: string, into = dataDir, free = Number.POSITIVE_INFINITY) {
  return requestRestore(
    into,
    {
      backup: name,
      requestedAt: NOW + 1,
      requestedBy: { userId: 'u1', deviceId: 'd1' },
      newDevice: null,
    },
    {
      migrations: MIGRATIONS,
      freeBytes: () => Promise.resolve(free),
      margin: MIB,
      carryOver: () => CARRIES_NOTHING,
    },
  );
}

/** The record of the restore asked for in the data folder. */
async function record(): Promise<{ unpacked: string; replaced: string; setAside: string[] }> {
  return JSON.parse(await readFile(path.join(dataDir, RESTORE_FILE), 'utf8')) as {
    unpacked: string;
    replaced: string;
    setAside: string[];
  };
}

/** What the backups folder holds but backups: what a restore unpacked, or what it replaced. */
async function besideBackups(): Promise<string[]> {
  return (await readdir(path.join(dataDir, BACKUPS_DIR))).filter(
    (name) => !name.endsWith('.tar.gz'),
  );
}

function quietLog() {
  return { info: vi.fn<(message: string) => void>(), warn: vi.fn<(message: string) => void>() };
}

/** A start of the server in the data folder INTO: it carries through what restore is asked for. */
function resume(into = dataDir, log = quietLog()) {
  return resumeRestore({ dataDir: into, clock: () => NOW + 2, log });
}

/** Restores the backup FILE into the data folder INTO: asks for it, then starts the server. */
async function restore(file: string, into = dataDir, log = quietLog()): Promise<ResumedRestore> {
  const backupsDir = path.join(into, BACKUPS_DIR);
  await mkdir(backupsDir, { recursive: true });
  if (path.dirname(file) !== backupsDir)
    await copyFile(file, path.join(backupsDir, path.basename(file)));
  await ask(path.basename(file), into);
  return resume(into, log);
}

/** The folder that holds what the restore RESUMED replaced. */
function replacedIn(resumed: ResumedRestore): string {
  if (resumed.kind !== 'restored') throw new Error(`Not restored: ${resumed.kind}`);
  return path.join(dataDir, BACKUPS_DIR, resumed.state.replaced);
}

/** Each entry of the archive FILE, as `<path> <type>`. */
async function entriesOf(file: string): Promise<string[]> {
  const entries: string[] = [];
  await tar.list({ file, onEntry: (entry) => void entries.push(`${entry.path} ${entry.type}`) });
  return entries;
}

function workshopName(file: string): string {
  const restored = openDatabase(file);
  try {
    const row = restored.prepare('SELECT name FROM workshops').get() as { name: string };
    expect(integrityProblems(restored)).toEqual([]);
    return row.name;
  } finally {
    closeDatabase(restored);
  }
}

/** Whether the file system keeps Unix permission bits; Windows doesn't. */
function keepsPermissionBits(dir: string): boolean {
  const probe = path.join(dir, 'mode-probe');
  writeFileSync(probe, '', { mode: 0o600 });
  const kept = (statSync(probe).mode & 0o777) === 0o600;
  rmSync(probe);
  return kept;
}

/**
 * The backup FILE, unpacked, changed by CHANGE, and packed again with the entries it then has, and
 * the EXTRA ones that CHANGE gives: a file a second time, or a folder with what it holds.
 */
async function repacked(
  file: string,
  change: (dir: string) => Promise<readonly string[]>,
): Promise<string> {
  const dir = await mkdtemp(path.join(dataDir, 'tamper-'));
  await tar.x({ file, cwd: dir });
  const extra = await change(dir);
  const entries = (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
    )
    .filter((entry) => !extra.some((folder) => entry.startsWith(`${folder}/`)))
    .sort((a, b) => (a === 'manifest.json' ? -1 : b === 'manifest.json' ? 1 : a.localeCompare(b)));
  const out = path.join(dataDir, 'repacked.tar.gz');
  await tar.c({ file: out, cwd: dir, gzip: true, portable: true }, [...entries, ...extra]);
  return out;
}

/** The backup FILE, unpacked, changed by CHANGE, and packed again with the entries it then has. */
async function tamper(file: string, change: (dir: string) => Promise<void>): Promise<string> {
  const dir = await mkdtemp(path.join(dataDir, 'tamper-'));
  await tar.x({ file, cwd: dir });
  await change(dir);
  const entries = (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
    )
    .sort((a, b) => (a === 'manifest.json' ? -1 : b === 'manifest.json' ? 1 : a.localeCompare(b)));
  const out = path.join(dataDir, 'tampered.tar.gz');
  await tar.c({ file: out, cwd: dir, gzip: true, portable: true }, entries);
  return out;
}

function check(file: string, migrations = MIGRATIONS) {
  return verifyBackup(file, { scratchDir: dataDir, migrations });
}

describe('createBackup', () => {
  it('archives the database, the TLS material and the attachments, its manifest first', async () => {
    const { file, manifest } = await backup();

    expect(path.relative(dataDir, file)).toBe(
      path.join(BACKUPS_DIR, 'motoservice-2026-12-31T08-15-00.000Z.tar.gz'),
    );
    const entries = await entriesOf(file);
    expect(entries[0]).toBe('manifest.json File');
    expect(entries.slice(1).sort()).toEqual([
      'attachments/ab/photo.jpg File',
      'database.db File',
      'tls/ca/ca.key File',
      'tls/server.crt File',
    ]);
    expect(manifest).toMatchObject({
      format: 1,
      appVersion: '0.1.0-test',
      schemaVersion: MIGRATIONS.length,
      createdAt: NOW,
    });
    expect(manifest.files.find((entry) => entry.path === 'attachments/ab/photo.jpg')).toEqual({
      path: 'attachments/ab/photo.jpg',
      size: PHOTO.length,
      sha256: createHash('sha256').update(PHOTO).digest('hex'),
    });
  });

  it('gives the archive no name when its check fails, and leaves nothing', async () => {
    let checked: string | undefined;
    const creating = createBackup({
      db,
      dataDir,
      appVersion: '0.1.0-test',
      now: NOW,
      check: async (archive) => {
        checked = archive;
        expect((await entriesOf(archive))[0]).toBe('manifest.json File');
        throw new Error('refused');
      },
    });

    await expect(creating).rejects.toThrow('refused');
    expect(checked).toBeDefined();
    expect(await readdir(path.join(dataDir, BACKUPS_DIR))).toEqual([]);
  });

  it('leaves nothing behind but the archive, and never replaces a backup of the same name', async () => {
    const { file } = await backup();

    await expect(backup()).rejects.toThrow(/EEXIST/);
    expect(await readdir(path.join(dataDir, BACKUPS_DIR))).toEqual([path.basename(file)]);
  });

  it('copies the open database with what is only in its WAL yet, as a copy of its file would not', async () => {
    db.prepare('UPDATE workshops SET name = ?').run('Renamed In The WAL');
    expect(statSync(path.join(dataDir, `${DATABASE_FILE}-wal`)).size).toBeGreaterThan(0);

    const { file } = await backup();

    const dir = await mkdtemp(path.join(dataDir, 'read-'));
    await tar.x({ file, cwd: dir });
    expect(workshopName(path.join(dir, 'database.db'))).toBe('Renamed In The WAL');
    // The server's connection goes on as before.
    expect(db.prepare('SELECT name FROM workshops').get()).toEqual({ name: 'Renamed In The WAL' });
  });

  it('archives two names of one file as two files, which a backup may hold', async () => {
    const photo = path.join(dataDir, 'attachments', 'ab', 'photo.jpg');
    await link(photo, path.join(dataDir, 'attachments', 'ab', 'same-photo.jpg'));
    await link(path.join(dataDir, 'tls', 'server.crt'), path.join(dataDir, 'attachments', 'crt'));

    const { file } = await backup();

    const entries = await entriesOf(file);
    expect(entries).toContain('attachments/ab/same-photo.jpg File');
    expect(entries.filter((entry) => !entry.endsWith(' File'))).toEqual([]);
    expect((await check(file)).problems).toEqual([]);
  });

  it('leaves out a file removed while the backup is made', async () => {
    failing.removedBeforeLink.add(path.join(dataDir, 'attachments', 'ab', 'photo.jpg'));

    const { manifest } = await backup();

    expect(manifest.files.map((entry) => entry.path)).not.toContain('attachments/ab/photo.jpg');
    expect(manifest.files.map((entry) => entry.path)).toContain('tls/server.crt');
  });

  it('leaves out a file still being written', async () => {
    await writeFile(path.join(dataDir, 'tls', 'server.key.tmp'), 'half a key');

    const { manifest } = await backup();

    expect(manifest.files.map((entry) => entry.path)).not.toContain('tls/server.key.tmp');
  });

  it('keeps the CA key private, in the archive and once restored', async () => {
    const { file } = await backup();
    const otherMachine = await mkdtemp(path.join(os.tmpdir(), 'motoservice-restore-'));
    try {
      await restore(file, otherMachine);

      // Windows keeps no permission bits, and there only development runs.
      if (keepsPermissionBits(dataDir)) {
        expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(statSync(path.join(otherMachine, 'tls', 'ca', 'ca.key')).mode & 0o777).toBe(0o600);
      }
    } finally {
      await rm(otherMachine, { recursive: true, force: true });
    }
  });
});

describe('readManifest', () => {
  it('reads the manifest from the first entry, as the backup was made', async () => {
    const { file, manifest } = await backup();

    expect(await readManifest(file)).toEqual(manifest);
  });

  it("refuses an archive that doesn't start with its manifest, or is no archive at all", async () => {
    await writeFile(path.join(dataDir, 'readme.txt'), 'not a manifest');
    const noManifest = path.join(dataDir, 'no-manifest.tar.gz');
    await tar.c({ file: noManifest, cwd: dataDir, gzip: true }, ['readme.txt']);
    const notAnArchive = path.join(dataDir, 'not-an-archive.tar.gz');
    await writeFile(notAnArchive, 'plain text');

    await expect(readManifest(noManifest)).rejects.toThrow(/^it doesn't start with its manifest$/);
    await expect(readManifest(notAnArchive)).rejects.toBeInstanceOf(BackupError);
  });

  it('refuses a manifest it cannot read', async () => {
    const { file } = await backup();
    const tampered = await tamper(file, (dir) => writeFile(path.join(dir, 'manifest.json'), '{'));

    await expect(readManifest(tampered)).rejects.toThrow(/^its manifest can't be read/);
  });

  it('throws what goes wrong on the server, such as a missing file, as it is', async () => {
    await expect(readManifest(path.join(dataDir, 'missing.tar.gz'))).rejects.toThrow(/ENOENT/);
  });

  it(
    'unpacks, given the manifest, only the files it lists, each once and at its size, and the folders that hold them',
    { timeout: 30_000 },
    async () => {
      const { file, manifest } = await backup();
      const unlisted = await repacked(file, async (dir) => {
        await writeFile(path.join(dir, 'tls', 'stuffing.bin'), 'not listed');
        return [];
      });
      const unlistedFile = await readFile(unlisted);
      const twice = await repacked(file, () => Promise.resolve(['database.db']));
      const twiceFile = await readFile(twice);
      const resized = await repacked(file, (dir) =>
        writeFile(path.join(dir, 'tls', 'server.crt'), 'another certificate\n').then(() => []),
      );
      const resizedFile = await readFile(resized);
      const folders = await repacked(file, async (dir) => {
        for (let n = 0; n < 50; n += 1) {
          await mkdir(path.join(dir, 'attachments', 'flood', String(n)), { recursive: true });
        }
        return ['attachments/flood'];
      });
      const foldersFile = await readFile(folders);
      const into = await mkdtemp(path.join(dataDir, 'into-'));
      const unpack = async (bytes: Buffer) => {
        const archive = path.join(dataDir, 'archive.tar.gz');
        await writeFile(archive, bytes);
        return unpackBackup(archive, into, { manifest });
      };

      await expect(unpack(unlistedFile)).rejects.toThrow(
        "it holds tls/stuffing.bin, which its manifest doesn't list",
      );
      await expect(unpack(twiceFile)).rejects.toThrow('it holds database.db more than once');
      await expect(unpack(resizedFile)).rejects.toThrow(
        /^it holds tls\/server\.crt at \d+ bytes, where its manifest lists \d+$/,
      );
      await expect(unpack(foldersFile)).rejects.toThrow(
        /^it holds the folder attachments\/flood\/?, which holds nothing its manifest lists$/,
      );
      expect(await readdir(into)).toEqual([]);
      // Without the manifest, the check after unpacking finds what is wrong.
      const kept = path.join(dataDir, 'unlisted.tar.gz');
      await writeFile(kept, unlistedFile);
      const { problems } = await check(kept);
      expect(problems).toEqual(['tls/stuffing.bin is not in its manifest']);
    },
  );

  it('refuses a manifest larger than a manifest may be, before it reads it, and so does unpacking', async () => {
    const { file } = await backup();
    const tooLarge = /^its manifest takes \d+ bytes, more than a manifest may \(100\)$/;

    await expect(readManifest(file, { maxManifestBytes: 100 })).rejects.toThrow(tooLarge);
    await expect(unpackBackup(file, dataDir, { maxManifestBytes: 100 })).rejects.toThrow(tooLarge);
    expect(await readdir(dataDir)).not.toContainEqual(expect.stringMatching(/^\.unpack-/));
  });
});

describe('verifyBackup', () => {
  it('passes a sound backup', async () => {
    const { file, manifest } = await backup();

    const result = await check(file);

    expect(result).toEqual({ manifest, problems: [] });
    expect(await readdir(dataDir)).not.toContainEqual(expect.stringMatching(/^\.unpack-/));
  });

  it('finds a file that changed since, one that is missing, and one it never listed', async () => {
    const { file } = await backup();
    const tampered = await tamper(file, async (dir) => {
      await writeFile(path.join(dir, 'tls', 'server.crt'), 'another certificate\n');
      await rm(path.join(dir, 'tls', 'ca', 'ca.key'));
      await writeFile(path.join(dir, 'attachments', 'ab', 'extra.jpg'), 'extra');
    });

    const { problems } = await check(tampered);

    expect(problems).toEqual([
      'tls/ca/ca.key is missing',
      'tls/server.crt is not as it was saved',
      'attachments/ab/extra.jpg is not in its manifest',
    ]);
  });

  it('refuses links and paths outside, extracts none of them, and names the first', async () => {
    const evil = path.join(dataDir, 'evil.tar.gz');
    const long = `junk/${'x'.repeat(300)}`;
    // Each as the first, with those after it. preservePaths, so that /rooted stays rooted.
    const entries = () => [
      new tar.WriteEntry({ path: 'tls/ca', type: 'SymbolicLink', linkpath: '/etc' }),
      new tar.WriteEntry({ path: 'attachments/hard', type: 'Link', linkpath: 'manifest.json' }),
      new tar.WriteEntry({ path: '../escaped', mode: 0o644 }, 'outside'),
      new tar.WriteEntry({ path: '/rooted', mode: 0o644 }, 'rooted'),
      new tar.WriteEntry({ path: 'install-id', mode: 0o644 }, 'not a backup file'),
      // Only its start: an archive can name an entry with a megabyte.
      new tar.WriteEntry({ path: long, mode: 0o644 }, 'long'),
    ];
    const named = ['tls/ca', 'attachments/hard', '../escaped', '/rooted', 'install-id'];
    for (const [first, name] of [...named, `${long.slice(0, 200)}...`].entries()) {
      await tar.c({ file: evil, gzip: true, preservePaths: true }, [
        new tar.WriteEntry({ path: 'manifest.json', mode: 0o644 }, '{}'),
        ...entries().slice(first),
      ]);

      const { problems } = await check(evil);

      expect(problems).toEqual([`it holds what no backup holds: ${name}`]);
    }
    // Where ../escaped would have gone from the scratch folder.
    await expect(readFile(path.join(dataDir, 'escaped'))).rejects.toThrow(/ENOENT/);
  });

  it('cuts short a problem that quotes its database, such as the name of a migration', async () => {
    const { file } = await backup();
    const tampered = await tamper(file, async (dir) => {
      const databaseFile = path.join(dir, 'database.db');
      const db = openDatabase(databaseFile);
      try {
        db.prepare('UPDATE schema_migrations SET tag = ? WHERE position = 1').run('x'.repeat(1000));
      } finally {
        closeDatabase(db);
      }
      // The manifest lists the database as it now is, so that the check gets as far as opening it.
      const manifestFile = path.join(dir, 'manifest.json');
      const manifest = manifestSchema.parse(JSON.parse(await readFile(manifestFile, 'utf8')));
      const bytes = await readFile(databaseFile);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const files = manifest.files.map((entry) =>
        entry.path === 'database.db' ? { ...entry, size: bytes.length, sha256 } : entry,
      );
      await writeFile(manifestFile, JSON.stringify({ ...manifest, files }));
    });

    const { problems } = await check(tampered);

    expect(problems).toEqual([
      expect.stringMatching(/^its database can't be used: The database's migration 1 is x+\.\.\.$/),
    ]);
    expect(problems[0]).toHaveLength(503);
  });

  it('lists at most its limit of problems, each path cut short, and counts the rest', async () => {
    const { file } = await backup();
    const long = `attachments/${'a'.repeat(300)}`;
    const missing = [
      long,
      ...Array.from({ length: MAX_PROBLEMS + 4 }, (_, i) => `attachments/gone-${i}`),
    ];
    const tampered = await tamper(file, async (dir) => {
      const manifest = manifestSchema.parse(
        JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8')),
      );
      const files = missing.map((entry) => ({ path: entry, size: 1, sha256: '0'.repeat(64) }));
      await writeFile(
        path.join(dir, 'manifest.json'),
        JSON.stringify({ ...manifest, files: [...files, ...manifest.files] }),
      );
    });

    const { problems } = await check(tampered);

    expect(problems).toEqual([
      `${long.slice(0, 200)}... is missing`,
      ...missing.slice(1, MAX_PROBLEMS).map((entry) => `${entry} is missing`),
      'and 5 more',
    ]);
  });

  it('refuses a database newer than the server, as a newer version left it', async () => {
    const { file } = await backup();

    const { problems } = await check(file, MIGRATIONS.slice(0, -1));

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/newer than this server's/);
  });

  it('reports what is no archive at all, and an archive cut short', async () => {
    const { file } = await backup();
    const bytes = await readFile(file);
    const cut = path.join(dataDir, 'cut.tar.gz');
    await writeFile(cut, bytes.subarray(0, Math.floor(bytes.length / 2)));
    const notAnArchive = path.join(dataDir, 'not-an-archive.tar.gz');
    await writeFile(notAnArchive, 'plain text');

    for (const unreadable of [cut, notAnArchive]) {
      const { problems } = await check(unreadable);

      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/^it can't be read: /);
    }
  });

  it('throws what goes wrong on the server, such as a missing file, rather than report it', async () => {
    await expect(check(path.join(dataDir, 'missing.tar.gz'))).rejects.toThrow(/ENOENT/);
  });

  it('finds a damaged manifest', async () => {
    const { file } = await backup();
    const tampered = await tamper(file, (dir) =>
      writeFile(path.join(dir, 'manifest.json'), '{"format": 2}'),
    );

    const { manifest, problems } = await check(tampered);

    expect(manifest).toBeUndefined();
    expect(problems).toEqual([expect.stringMatching(/^its manifest can't be read: format: /)]);
  });
});

// Each test makes a real backup and restores it: on a slow Windows runner, some took longer than
// Vitest's default 5 s (#96).
describe('restoring a backup', { timeout: 30_000 }, () => {
  it('restores the database and the files, and the database passes the integrity check (spec §15, case 12)', async () => {
    const { file } = await backup();
    db.prepare('UPDATE workshops SET name = ?').run('Changed After The Backup');
    await writeFile(path.join(dataDir, 'tls', 'server.crt'), 'a certificate issued since\n');
    await writeFile(path.join(dataDir, CHANGES_FILE), '{"changes": []}\n');
    await mkdir(path.join(dataDir, COPIES_DIR));
    await writeFile(path.join(dataDir, COPIES_DIR, 'copy.db'), 'a copy before a change\n');
    closeDatabase(db);

    const replaced = replacedIn(await restore(file));

    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Synthetic Workshop');
    expect(await readFile(path.join(dataDir, 'tls', 'server.crt'), 'utf8')).toBe(
      'not a real certificate\n',
    );
    expect(await readFile(path.join(dataDir, 'attachments', 'ab', 'photo.jpg'))).toEqual(PHOTO);
    // What it replaced, kept as it was. The record of changes and their copies go with the
    // database they belong to, so that the next start can't put an old copy back.
    expect(workshopName(path.join(replaced, DATABASE_FILE))).toBe('Changed After The Backup');
    expect(await readFile(path.join(replaced, 'tls', 'server.crt'), 'utf8')).toBe(
      'a certificate issued since\n',
    );
    expect(await readFile(path.join(replaced, CHANGES_FILE), 'utf8')).toBe('{"changes": []}\n');
    expect(await readFile(path.join(replaced, COPIES_DIR, 'copy.db'), 'utf8')).toBe(
      'a copy before a change\n',
    );
    await expect(readFile(path.join(dataDir, CHANGES_FILE))).rejects.toThrow(/ENOENT/);
    await expect(readdir(path.join(dataDir, COPIES_DIR))).rejects.toThrow(/ENOENT/);
    // The server's own files stay, and so do the backups. Nothing unpacked is left.
    expect(await readFile(path.join(dataDir, 'install-id'), 'utf8')).toBe(
      'not a real install ID\n',
    );
    expect((await readdir(path.join(dataDir, BACKUPS_DIR))).sort()).toEqual(
      [path.basename(file), path.basename(replaced)].sort(),
    );
  });

  it('sets aside the WAL of the database it replaces, which SQLite would roll into the restored one', async () => {
    const { file } = await backup();
    db.pragma('wal_autocheckpoint = 0');
    db.prepare('UPDATE workshops SET name = ?').run('Only In The Old WAL');
    const wal = path.join(dataDir, `${DATABASE_FILE}-wal`);
    const oldWal = await readFile(wal);
    closeDatabase(db);
    // As a crash leaves it: the WAL beside the database.
    await writeFile(wal, oldWal);

    const replaced = replacedIn(await restore(file));

    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Synthetic Workshop');
    expect(await readFile(path.join(replaced, `${DATABASE_FILE}-wal`))).toEqual(oldWal);
  });

  it('restores onto another machine, whose data folder is empty', async () => {
    const { file } = await backup();
    const otherMachine = await mkdtemp(path.join(os.tmpdir(), 'motoservice-restore-'));
    try {
      expect((await restore(file, otherMachine)).kind).toBe('restored');

      expect(workshopName(path.join(otherMachine, DATABASE_FILE))).toBe('Synthetic Workshop');
      expect(await readFile(path.join(otherMachine, 'tls', 'ca', 'ca.key'), 'utf8')).toBe(
        'not a real key\n',
      );
    } finally {
      await rm(otherMachine, { recursive: true, force: true });
    }
  });

  it('refuses a backup a newer server made as it is asked for, before it unpacks it', async () => {
    const { file } = await backup();
    const newer = await tamper(file, async (dir) => {
      const manifest = path.join(dir, 'manifest.json');
      const parsed = JSON.parse(await readFile(manifest, 'utf8')) as { schemaVersion: number };
      await writeFile(
        manifest,
        JSON.stringify({ ...parsed, schemaVersion: MIGRATIONS.length + 1 }),
      );
    });
    await copyFile(newer, path.join(dataDir, BACKUPS_DIR, 'newer.tar.gz'));
    const before = await readdir(dataDir);

    const refusal = await ask('newer.tar.gz').then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(refusal).toBeInstanceOf(RestoreRefusal);
    expect(refusal).toMatchObject({
      reason: 'too-new',
      message: expect.stringMatching(
        /^it was made by MotoService .+: update the server first$/,
      ) as unknown,
    });
    expect((await readdir(dataDir)).sort()).toEqual(before.sort());
    expect(await besideBackups()).toEqual([]);
  });

  it('refuses a backup that fails its check as it is asked for, and leaves nothing', async () => {
    const { file } = await backup();
    const tampered = await tamper(file, (dir) =>
      writeFile(path.join(dir, 'tls', 'server.crt'), 'another certificate\n'),
    );
    await copyFile(tampered, path.join(dataDir, BACKUPS_DIR, 'tampered.tar.gz'));
    const before = await readdir(dataDir);

    const refusal = await ask('tampered.tar.gz').then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(refusal).toBeInstanceOf(RestoreRefusal);
    expect(refusal).toMatchObject({
      reason: 'damaged',
      message: expect.stringMatching(
        /^it holds tls\/server\.crt at \d+ bytes, where its manifest lists \d+$/,
      ) as unknown,
    });
    expect((await readdir(dataDir)).sort()).toEqual(before.sort());
    expect(await besideBackups()).toEqual([]);
    expect(await resume()).toEqual({ kind: 'none' });
  });

  it("refuses an archive that can't be read, and leaves nothing", async () => {
    await mkdir(path.join(dataDir, BACKUPS_DIR));
    await writeFile(path.join(dataDir, BACKUPS_DIR, 'not-an-archive.tar.gz'), 'plain text');

    await expect(ask('not-an-archive.tar.gz')).rejects.toMatchObject({ reason: 'damaged' });

    expect(await besideBackups()).toEqual([]);
    await expect(readFile(path.join(dataDir, RESTORE_FILE))).rejects.toThrow(/ENOENT/);
  });

  it('refuses a backup made before the setup, which would wipe the workshop', async () => {
    db.prepare('UPDATE users SET must_change_password = 1').run();
    const { file } = await backup();

    await expect(ask(path.basename(file))).rejects.toMatchObject({
      reason: 'before-setup',
      message: expect.stringMatching(/made before the setup/) as unknown,
    });

    expect(await besideBackups()).toEqual([]);
  });

  it('takes a backup whose every password is temporary, once the setup was finished (docs/modules/users.md)', async () => {
    db.prepare('UPDATE users SET must_change_password = 1').run();
    db.prepare(
      "INSERT INTO audit_log (id, workshop_id, at, actor_id, action, entity_type, entity_id) VALUES ('a1', 'w1', ?, 'u1', 'setup.finished', 'workshop', 'w1')",
    ).run(NOW);
    const { file } = await backup();

    await expect(ask(path.basename(file))).resolves.toBeUndefined();
  });

  it('refuses a backup that would leave no active owner once what changed since carries over (decision 5)', async () => {
    // The owner the backup knows holds the owner preset.
    const holds = db.prepare(
      "INSERT INTO user_permission_sets (workshop_id, user_id, permission_set_id) VALUES ('w1', ?, 'owner-set')",
    );
    const { file } = await backup();
    // Since: an owner added after the backup deactivated the one it knows.
    db.prepare(
      "INSERT INTO users (id, workshop_id, login, display_name, password_hash, created_at, updated_at) VALUES ('u2', 'w1', 'second', 'Second Owner', 'not a real hash', ?, ?)",
    ).run(NOW, NOW);
    holds.run('u2');
    db.prepare("UPDATE users SET status = 'deactivated' WHERE id = 'u1'").run();
    const before = await readdir(dataDir);
    const request = (userId: string) =>
      requestRestore(
        dataDir,
        {
          backup: path.basename(file),
          requestedAt: NOW + 1,
          requestedBy: { userId, deviceId: 'd1' },
          newDevice: null,
        },
        {
          migrations: MIGRATIONS,
          freeBytes: () => Promise.resolve(Number.POSITIVE_INFINITY),
          margin: MIB,
          carryOver: () => carryOverOf(db, 'd1', unexpected),
        },
      );

    await expect(request('u2')).rejects.toMatchObject({
      reason: 'leaves-no-owner',
      message: expect.stringMatching(/no active user with the owner preset/) as unknown,
    });

    expect((await readdir(dataDir)).sort()).toEqual(before.sort());
    expect(await besideBackups()).toEqual([]);
    expect(await resume()).toEqual({ kind: 'none' });
    // Once the owner it knows is back, it may be restored.
    db.prepare("UPDATE users SET status = 'active' WHERE id = 'u1'").run();
    await expect(request('u2')).resolves.toBeUndefined();
  });

  it('unpacks a backup only with room for it and the margin, and refuses it otherwise', async () => {
    const { file, manifest } = await backup();
    const size = manifest.files.reduce((sum, entry) => sum + entry.size, 0);

    await expect(ask(path.basename(file), dataDir, size + MIB - 1)).rejects.toMatchObject({
      reason: 'no-space',
      message: expect.stringMatching(/too little free disk space to unpack it/) as unknown,
    });

    expect(await besideBackups()).toEqual([]);
    await expect(readFile(path.join(dataDir, RESTORE_FILE))).rejects.toThrow(/ENOENT/);
    await ask(path.basename(file), dataDir, size + MIB);
    expect(await besideBackups()).toEqual([(await record()).unpacked]);
  });

  it('says the disk is full when it fills as the request is written, and leaves nothing', async () => {
    const { file } = await backup();
    failing.renameCode = 'ENOSPC';
    failing.renames.set(path.join(dataDir, RESTORE_FILE), 1);

    await expect(ask(path.basename(file))).rejects.toMatchObject({
      reason: 'no-space',
      message: expect.stringMatching(/^the disk is full: ENOSPC/) as unknown,
    });

    expect(await besideBackups()).toEqual([]);
  });

  it('throws what goes wrong on the server, such as a missing backup, and leaves nothing', async () => {
    await mkdir(path.join(dataDir, BACKUPS_DIR));

    await expect(ask('motoservice-2026-12-01T00-00-00.000Z.tar.gz')).rejects.toThrow(/ENOENT/);

    expect(await besideBackups()).toEqual([]);
  });

  it('leaves nothing when the request fails to reach the disk', async () => {
    const { file } = await backup();
    failing.renames.set(path.join(dataDir, RESTORE_FILE), 1);

    await expect(ask(path.basename(file))).rejects.toThrow(/EIO/);

    await expect(readFile(path.join(dataDir, RESTORE_FILE))).rejects.toThrow(/ENOENT/);
    expect(await besideBackups()).toEqual([]);
  });

  it('fails, changing nothing, when what it unpacked is gone by the time the server starts', async () => {
    const { file } = await backup();
    closeDatabase(db);
    await ask(path.basename(file));
    await rm(path.join(dataDir, BACKUPS_DIR, (await record()).unpacked), { recursive: true });
    const log = quietLog();

    expect(await resume(dataDir, log)).toEqual({ kind: 'failed' });

    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Synthetic Workshop');
    expect(await readRestoreResult(dataDir)).toEqual({
      at: NOW + 2,
      backup: path.basename(file),
      outcome: 'failed',
      reason: 'failed',
      carryOver: null,
    });
    await expect(readFile(path.join(dataDir, RESTORE_FILE))).rejects.toThrow(/ENOENT/);
    expect(await besideBackups()).toEqual([]);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringMatching(/can't be restored, and nothing changed: .*no longer holds the backup/),
    );
  });

  it('puts back what it set aside when a step fails part way, and says it failed', async () => {
    const { file } = await backup();
    db.prepare('UPDATE workshops SET name = ?').run('Changed After The Backup');
    await writeFile(path.join(dataDir, 'tls', 'server.crt'), 'a certificate issued since\n');
    await writeFile(path.join(dataDir, CHANGES_FILE), '{"changes": []}\n');
    closeDatabase(db);
    const before = await readdir(dataDir);
    // The backup's attachments/ coming in, once its database and tls/ are in place.
    failing.renames.set(path.join(dataDir, 'attachments'), 1);

    expect(await restore(file)).toEqual({ kind: 'failed' });

    expect((await readdir(dataDir)).sort()).toEqual([...before, RESTORE_RESULT_FILE].sort());
    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Changed After The Backup');
    expect(await readFile(path.join(dataDir, 'tls', 'server.crt'), 'utf8')).toBe(
      'a certificate issued since\n',
    );
    expect(await readFile(path.join(dataDir, CHANGES_FILE), 'utf8')).toBe('{"changes": []}\n');
    expect(await readdir(path.join(dataDir, BACKUPS_DIR))).toEqual([path.basename(file)]);
    expect((await readRestoreResult(dataDir))?.reason).toBe('failed');
  });

  it("names what it couldn't put back, keeps the record, and the next start finishes the restore", async () => {
    const { file } = await backup();
    db.prepare('UPDATE workshops SET name = ?').run('Changed After The Backup');
    closeDatabase(db);
    // The attachments coming in, then the old ones going back.
    failing.renames.set(path.join(dataDir, 'attachments'), 2);

    await expect(restore(file)).rejects.toThrow(
      /failed part way, and attachments couldn't be put right: backups\/replaced-[^ ]+ holds what it set aside/,
    );
    // The server doesn't start on half a restore.
    expect(JSON.parse(await readFile(path.join(dataDir, RESTORE_FILE), 'utf8'))).toMatchObject({
      phase: 'moving',
    });

    const replaced = replacedIn(await resume());

    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Synthetic Workshop');
    expect(await readFile(path.join(dataDir, 'attachments', 'ab', 'photo.jpg'))).toEqual(PHOTO);
    expect(workshopName(path.join(replaced, DATABASE_FILE))).toBe('Changed After The Backup');
  });

  // Each rename that a power loss could stop: the state's own, and each move of a file.
  it.each(Array.from({ length: 10 }, (_, renames) => renames))(
    'finishes a restore that a power loss stopped after %i renames, as the server starts again',
    async (renames) => {
      const { file } = await backup();
      db.prepare('UPDATE workshops SET name = ?').run('Changed After The Backup');
      await writeFile(path.join(dataDir, CHANGES_FILE), '{"changes": []}\n');
      await mkdir(path.join(dataDir, COPIES_DIR));
      await writeFile(path.join(dataDir, COPIES_DIR, 'copy.db'), 'a copy before a change\n');
      closeDatabase(db);
      await ask(path.basename(file));
      // From then on, nothing gets to the disk.
      failing.renamesLeft = renames;

      // Whatever it tried next failed too: to go on, or to put things back.
      await expect(resume()).rejects.toThrow(/EIO|couldn't be put right/);
      failing.renamesLeft = undefined;
      const resumed = await resume();

      const replaced = replacedIn(resumed);
      expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Synthetic Workshop');
      expect(await readFile(path.join(dataDir, 'attachments', 'ab', 'photo.jpg'))).toEqual(PHOTO);
      expect(await readFile(path.join(dataDir, 'tls', 'ca', 'ca.key'), 'utf8')).toBe(
        'not a real key\n',
      );
      expect(workshopName(path.join(replaced, DATABASE_FILE))).toBe('Changed After The Backup');
      expect(await readFile(path.join(replaced, COPIES_DIR, 'copy.db'), 'utf8')).toBe(
        'a copy before a change\n',
      );
      await expect(readFile(path.join(dataDir, CHANGES_FILE))).rejects.toThrow(/ENOENT/);
    },
  );

  it('hands on the restored state until it is forgotten, and says it succeeded once recorded', async () => {
    const { file } = await backup();
    closeDatabase(db);
    await ask(path.basename(file));
    const first = await resume();
    if (first.kind !== 'restored') throw new Error('Not restored');

    // As the start of a version that is yet to become current.
    await recordRestored(dataDir, first.state, 'carried-over');
    expect(await resume()).toEqual(first);
    expect(await readRestoreResult(dataDir)).toEqual({
      at: NOW + 2,
      backup: path.basename(file),
      outcome: 'restored',
      reason: null,
      carryOver: 'carried-over',
    });
    await forgetRestore(dataDir, first.state, quietLog());

    expect(await resume()).toEqual({ kind: 'none' });
    expect(first.state).toEqual({
      phase: 'restored',
      backup: path.basename(file),
      requestedAt: NOW + 1,
      requestedBy: { userId: 'u1', deviceId: 'd1' },
      newDevice: null,
      replaced: `replaced-${new Date(NOW + 1).toISOString().replaceAll(':', '-')}`,
      restoredAt: NOW + 2,
    });
  });

  it('reads what the replaced database took away, as the start finishing the restore finds it', async () => {
    const { file } = await backup();
    const device = db.prepare(
      'INSERT INTO devices (id, workshop_id, kind, name, credential_hash, revoked_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    // Revoked after the backup was made, and the device that asks for the restore.
    device.run('d9', 'w1', 'phone', 'Lost phone', 'hash-d9', NOW + 1, NOW, NOW + 1);
    device.run('d1', 'w1', 'pc', 'Front desk', 'hash-d1', null, NOW, NOW);
    closeDatabase(db);
    const restored = await restore(file);
    if (restored.kind !== 'restored') throw new Error('Not restored');
    const log = quietLog();

    expect(await readCarryOver(dataDir, restored.state, log)).toEqual({
      revokedDevices: [{ id: 'd9', revokedAt: NOW + 1 }],
      deactivatedUsers: [],
      requestingDevice: {
        id: 'd1',
        kind: 'pc',
        name: 'Front desk',
        credentialHash: 'hash-d1',
        lastSeenAt: null,
        createdAt: NOW,
      },
      accounts: ACCOUNTS,
    });

    // A damaged one gives nothing, and says so; none at all gives nothing.
    await writeFile(path.join(replacedIn(restored), DATABASE_FILE), 'not a database');
    const nothing = CARRIES_NOTHING;
    expect(await readCarryOver(dataDir, restored.state, log)).toEqual(nothing);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringMatching(/^The database the restore replaced can't be read/),
    );
    await rm(path.join(replacedIn(restored), DATABASE_FILE));
    expect(await readCarryOver(dataDir, restored.state, log)).toEqual(nothing);
  });

  it('reads the replaced database without changing it, as a power loss left it, its WAL with it', async () => {
    const { file } = await backup();
    closeDatabase(db);
    const restored = await restore(file);
    if (restored.kind !== 'restored') throw new Error('Not restored');
    // A device revoked only in the WAL, as the files are when the power goes.
    const kept = path.join(replacedIn(restored), DATABASE_FILE);
    const writer = openDatabase(kept);
    writer
      .prepare(
        'INSERT INTO devices (id, workshop_id, kind, name, credential_hash, revoked_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run('d9', 'w1', 'phone', 'Lost phone', 'hash-d9', NOW + 1, NOW, NOW + 1);
    const aside = await mkdtemp(path.join(os.tmpdir(), 'motoservice-kept-'));
    await copyFile(kept, path.join(aside, 'db'));
    await copyFile(`${kept}-wal`, path.join(aside, 'wal'));
    writer.close();
    await copyFile(path.join(aside, 'db'), kept);
    await copyFile(path.join(aside, 'wal'), `${kept}-wal`);
    await rm(aside, { recursive: true, force: true });
    const before = [await readFile(kept), await readFile(`${kept}-wal`)];

    const carryOver = await readCarryOver(dataDir, restored.state, quietLog());

    expect(carryOver.revokedDevices).toEqual([{ id: 'd9', revokedAt: NOW + 1 }]);
    expect([await readFile(kept), await readFile(`${kept}-wal`)]).toEqual(before);
  });

  it('pairs the PC that asked in place of a setup, even when the replaced database is damaged', async () => {
    const { file } = await backup();
    // The database the restore replaces revoked a device after the backup was made.
    db.prepare(
      'INSERT INTO devices (id, workshop_id, kind, name, credential_hash, revoked_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run('d9', 'w1', 'phone', 'Lost phone', 'hash-d9', NOW + 1, NOW, NOW + 1);
    closeDatabase(db);
    const office = {
      id: 'office',
      kind: 'pc',
      name: 'Office PC',
      credentialHash: 'hash-office',
      lastSeenAt: null,
      createdAt: NOW + 1,
    } as const;
    await requestRestore(
      dataDir,
      { backup: path.basename(file), requestedAt: NOW + 1, requestedBy: null, newDevice: office },
      {
        migrations: MIGRATIONS,
        freeBytes: () => Promise.resolve(Number.POSITIVE_INFINITY),
        margin: MIB,
        carryOver: () => CARRIES_NOTHING,
      },
    );

    const restored = await resume();
    if (restored.kind !== 'restored') throw new Error('Not restored');
    const log = quietLog();

    expect(restored.state).toMatchObject({ requestedBy: null, newDevice: office });
    expect(await readCarryOver(dataDir, restored.state, log)).toEqual({
      revokedDevices: [{ id: 'd9', revokedAt: NOW + 1 }],
      deactivatedUsers: [],
      requestingDevice: office,
      accounts: ACCOUNTS,
    });
    // In safe mode the database it replaced is a damaged one.
    await writeFile(path.join(replacedIn(restored), DATABASE_FILE), 'not a database');
    expect(await readCarryOver(dataDir, restored.state, log)).toEqual({
      ...CARRIES_NOTHING,
      requestingDevice: office,
    });
  });

  it("says the backup's passwords and sets stand when the database it replaced can't be read, as in safe mode", async () => {
    const { file } = await backup();
    closeDatabase(db);
    await ask(path.basename(file));
    const restored = await resume();
    if (restored.kind !== 'restored') throw new Error('Not restored');
    await writeFile(path.join(replacedIn(restored), DATABASE_FILE), 'not a database');
    const database = openDatabase(path.join(dataDir, DATABASE_FILE));

    try {
      await finishRestoreAtStart({
        dataDir,
        database,
        state: restored.state,
        version: 'A',
        launcher: undefined,
        log: quietLog(),
      });
    } finally {
      closeDatabase(database);
    }

    expect(await readRestoreResult(dataDir)).toMatchObject({
      outcome: 'restored',
      carryOver: 'not-carried-over',
    });
  });

  it("still takes away again what was taken away when only the staff's accounts can't be read", async () => {
    db.prepare(
      "INSERT INTO users (id, workshop_id, login, display_name, password_hash, created_at, updated_at) VALUES ('u3', 'w1', 'mechanic', 'Synthetic Mechanic', 'not a real hash', ?, ?)",
    ).run(NOW, NOW);
    db.prepare(
      'INSERT INTO devices (id, workshop_id, kind, name, credential_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('d9', 'w1', 'phone', 'Lost phone', 'hash-d9', NOW, NOW);
    const { file } = await backup();
    // Since the backup was made: the phone was revoked, and the mechanic deactivated.
    db.prepare("UPDATE devices SET revoked_at = ? WHERE id = 'd9'").run(NOW + 1);
    db.prepare("UPDATE users SET status = 'deactivated' WHERE id = 'u3'").run();
    closeDatabase(db);
    await ask(path.basename(file));
    const restored = await resume();
    if (restored.kind !== 'restored') throw new Error('Not restored');
    // A table of the accounts can't be read in the database it replaced, as when a newer version
    // changed it, or a page of it is damaged.
    const replaced = openDatabase(path.join(replacedIn(restored), DATABASE_FILE));
    replaced.exec('ALTER TABLE permission_set_permissions RENAME TO permission_set_codes');
    closeDatabase(replaced);
    const log = quietLog();
    const database = openDatabase(path.join(dataDir, DATABASE_FILE));

    try {
      await finishRestoreAtStart({
        dataDir,
        database,
        state: restored.state,
        version: 'A',
        launcher: undefined,
        log,
      });

      expect(database.prepare("SELECT revoked_at FROM devices WHERE id = 'd9'").get()).toEqual({
        revoked_at: NOW + 1,
      });
      expect(database.prepare("SELECT status FROM users WHERE id = 'u3'").get()).toEqual({
        status: 'deactivated',
      });
    } finally {
      closeDatabase(database);
    }
    expect(await readRestoreResult(dataDir)).toMatchObject({
      outcome: 'restored',
      carryOver: 'not-carried-over',
    });
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /^The staff's accounts in the database the restore replaced can't be read/,
      ),
    );
  });

  it('finishes the restore, and says so, when carrying the staff over fails', async () => {
    const { file } = await backup();
    // Since the backup was made: the owner took another login, which the carry-over brings.
    db.prepare("UPDATE users SET login = 'boss' WHERE id = 'u1'").run();
    closeDatabase(db);
    await ask(path.basename(file));
    const restored = await resume();
    if (restored.kind !== 'restored') throw new Error('Not restored');
    const log = quietLog();
    const database = openDatabase(path.join(dataDir, DATABASE_FILE));
    // A fault in the carry-over, as a bug or data it never expected may make: every start would
    // otherwise fail on it while the restore is to be finished.
    database.exec(
      "CREATE TEMP TRIGGER carry_over_fails BEFORE UPDATE OF password_hash ON users BEGIN SELECT RAISE(ABORT, 'a fault in the carry-over'); END",
    );

    try {
      await finishRestoreAtStart({
        dataDir,
        database,
        state: restored.state,
        version: 'A',
        launcher: undefined,
        log,
      });

      expect(database.prepare("SELECT login FROM users WHERE id = 'u1'").get()).toEqual({
        login: 'owner',
      });
    } finally {
      closeDatabase(database);
    }
    expect(await readRestoreResult(dataDir)).toMatchObject({
      outcome: 'restored',
      carryOver: 'not-carried-over',
    });
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /^The staff's accounts couldn't be carried over into the restored database.*a fault in the carry-over$/,
      ),
    );
  });

  it('finishes a restore a start finished already as it recorded, reading nothing of the database it replaced', async () => {
    const { file } = await backup();
    db.prepare("UPDATE users SET login = 'boss' WHERE id = 'u1'").run();
    closeDatabase(db);
    await ask(path.basename(file));
    const restored = await resume();
    if (restored.kind !== 'restored') throw new Error('Not restored');
    const log = quietLog();
    const database = openDatabase(path.join(dataDir, DATABASE_FILE));
    const finish = () =>
      finishRestoreAtStart({
        dataDir,
        database,
        state: restored.state,
        version: 'A',
        // Tentative, as a trial of an update: the record stays for the next start.
        launcher: { state: { current: 'B', previous: undefined, failed: [] } },
        log,
      });

    try {
      await finish();
      // The next start finishes it again, as after an update undone, though the database it
      // replaced can no longer be read.
      await writeFile(path.join(replacedIn(restored), DATABASE_FILE), 'not a database');
      await rm(path.join(dataDir, RESTORE_RESULT_FILE));
      await finish();
    } finally {
      closeDatabase(database);
    }

    expect(await readRestoreResult(dataDir)).toMatchObject({
      outcome: 'restored',
      carryOver: 'carried-over',
    });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('reads the record of a restore from before the staff carried over as saying nothing of it', async () => {
    await writeFile(
      path.join(dataDir, RESTORE_RESULT_FILE),
      JSON.stringify({
        at: NOW,
        backup: 'motoservice-2026-12-30T00-00-00.000Z.tar.gz',
        outcome: 'restored',
        reason: null,
      }),
    );

    expect((await readRestoreResult(dataDir))?.carryOver).toBeNull();
  });

  it('reads a record from before a PC could ask in place of a setup as asking for none', async () => {
    const { file } = await backup();
    closeDatabase(db);
    await ask(path.basename(file));
    const older = JSON.parse(await readFile(path.join(dataDir, RESTORE_FILE), 'utf8')) as Record<
      string,
      unknown
    >;
    delete older.newDevice;
    await writeFile(path.join(dataDir, RESTORE_FILE), JSON.stringify(older));

    const restored = await resume();

    expect(restored).toMatchObject({ kind: 'restored', state: { newDevice: null } });
  });

  it('gives up, in safe mode, a restore whose database is damaged, and lets another be asked for', async () => {
    const { file } = await backup();
    closeDatabase(db);
    const restored = await restore(file);
    if (restored.kind !== 'restored') throw new Error('Not restored');
    // The database of safe mode: an empty one, which the restore must leave alone.
    const empty = openDatabase(':memory:');
    applyMigrations(empty, planMigrations(empty, MIGRATIONS), NOW);

    const unfinished = await concludeRestoreAtStart({
      dataDir,
      database: empty,
      state: restored.state,
      version: 'A',
      launcher: undefined,
      safeMode: true,
      log: quietLog(),
      now: () => NOW + 3,
    });

    expect(unfinished).toBeUndefined();
    expect(empty.prepare('SELECT COUNT(*) AS count FROM devices').get()).toEqual({ count: 0 });
    empty.close();

    expect(await readRestoreResult(dataDir)).toEqual({
      at: NOW + 3,
      backup: path.basename(file),
      outcome: 'failed',
      reason: 'failed',
      carryOver: null,
    });
    expect(await resume()).toEqual({ kind: 'none' });
    // What it replaced stays.
    expect(existsSync(replacedIn(restored))).toBe(true);
    await expect(ask(path.basename(file))).resolves.toBeUndefined();
  });

  it('finishes the restore again when the update that carried it out is undone, and forgets it once current', async () => {
    db.prepare(
      'INSERT INTO devices (id, workshop_id, kind, name, credential_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('d9', 'w1', 'phone', 'Lost phone', 'hash-d9', NOW, NOW);
    const { file } = await backup();
    // Lost after the backup was made.
    db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(NOW + 1, 'd9');
    closeDatabase(db);
    await ask(path.basename(file));
    const revokedAt = (database: Sqlite) =>
      (
        database.prepare("SELECT revoked_at FROM devices WHERE id = 'd9'").get() as {
          revoked_at: number | null;
        }
      ).revoked_at;

    // The restart starts an update as a trial, B, which migrates the restored database and finishes
    // the restore in it.
    const restored = await resume();
    if (restored.kind !== 'restored') throw new Error('Not restored');
    const update = [
      ...MIGRATIONS,
      {
        tag: '9999_update',
        statements: ['CREATE TABLE update_only (id TEXT PRIMARY KEY) STRICT'],
        sha256: 'f'.repeat(64),
      },
    ];
    const trialRun = {
      version: 'B',
      launcher: {
        state: { current: 'A', previous: undefined, failed: [] },
        pending: { version: 'B', byUpdater: true, downgrade: false },
      },
    };
    const trial = await openServiceDatabase({
      ...trialRun,
      dataDir,
      migrations: update,
      log: () => undefined,
    });
    const finishing = { dataDir, state: restored.state, log: quietLog() };
    expect(await finishRestoreAtStart({ ...finishing, ...trialRun, database: trial })).toEqual(
      restored.state,
    );
    expect(revokedAt(trial)).toBe(NOW + 1);
    closeDatabase(trial);
    expect(await readRestoreResult(dataDir)).toMatchObject({
      outcome: 'restored',
      // The database it replaced is the workshop's, and could be read.
      carryOver: 'carried-over',
    });

    // B never gets ready, and the launcher starts A again, which puts back the database B migrated.
    expect(await resume()).toEqual(restored);
    const currentRun = {
      version: 'A',
      launcher: { state: { current: 'A', previous: undefined, failed: ['B'] } },
    };
    const again = await openServiceDatabase({
      ...currentRun,
      dataDir,
      migrations: MIGRATIONS,
      log: () => undefined,
    });
    try {
      expect(revokedAt(again)).toBeNull();

      expect(
        await finishRestoreAtStart({ ...finishing, ...currentRun, database: again }),
      ).toBeUndefined();

      expect(revokedAt(again)).toBe(NOW + 1);
    } finally {
      closeDatabase(again);
    }
    expect(await resume()).toEqual({ kind: 'none' });
  });

  it('keeps what the newest restores replaced, and deletes the older', async () => {
    const { file } = await backup();
    closeDatabase(db);
    const older = ['2026-12-01', '2026-12-02', '2026-12-03'].map(
      (day) => `replaced-${day}T10-00-00.000Z`,
    );
    for (const name of older) {
      await mkdir(path.join(dataDir, BACKUPS_DIR, name, 'tls'), { recursive: true });
    }
    const log = quietLog();

    const restored = await restore(file);
    if (restored.kind !== 'restored') throw new Error('Not restored');
    await forgetRestore(dataDir, restored.state, log);

    const left = (await readdir(path.join(dataDir, BACKUPS_DIR))).filter((name) =>
      name.startsWith('replaced-'),
    );
    expect(left.sort()).toEqual([older[1], older[2], restored.state.replaced].sort());
    expect(log.info).toHaveBeenCalledWith(
      `Deleted backups/${older[0]}, what an older restore replaced`,
    );
  });

  it('never deletes what the restore it forgets replaced, though a clock set back dates it older', async () => {
    const { file } = await backup();
    closeDatabase(db);
    const newer = ['2027-01-01', '2027-01-02', '2027-01-03'].map(
      (day) => `replaced-${day}T10-00-00.000Z`,
    );
    for (const name of newer) {
      await mkdir(path.join(dataDir, BACKUPS_DIR, name, 'tls'), { recursive: true });
    }

    const restored = await restore(file);
    if (restored.kind !== 'restored') throw new Error('Not restored');
    await forgetRestore(dataDir, restored.state, quietLog());

    expect(workshopName(path.join(replacedIn(restored), DATABASE_FILE))).toBe('Synthetic Workshop');
    expect((await besideBackups()).sort()).toEqual([...newer, restored.state.replaced].sort());
  });

  it('asks for one restore at a time', async () => {
    const { file } = await backup();
    await ask(path.basename(file));
    const unpacked = await besideBackups();

    await expect(ask(path.basename(file))).rejects.toThrow(RestoreUnderWay);

    expect(await besideBackups()).toEqual(unpacked);
  });

  it('puts all back when what it unpacked is gone, rather than read the moves as done', async () => {
    const { file } = await backup();
    db.prepare('UPDATE workshops SET name = ?').run('Changed After The Backup');
    closeDatabase(db);
    await ask(path.basename(file));
    // Stopped once all is set aside, before the backup's database comes in.
    failing.renamesLeft = 4;
    await expect(resume()).rejects.toThrow(/couldn't be put right/);
    failing.renamesLeft = undefined;
    const { unpacked } = await record();
    await rm(path.join(dataDir, BACKUPS_DIR, unpacked), { recursive: true });

    expect(await resume()).toEqual({ kind: 'failed' });

    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Changed After The Backup');
    expect(await readFile(path.join(dataDir, 'attachments', 'ab', 'photo.jpg'))).toEqual(PHOTO);
  });

  it('keeps what it unpacked until the failure is recorded, so that a start cut short can go on', async () => {
    const { file } = await backup();
    db.prepare('UPDATE workshops SET name = ?').run('Changed After The Backup');
    closeDatabase(db);
    await ask(path.basename(file));
    // The attachments coming in, then the record that the restore failed.
    failing.renames.set(path.join(dataDir, 'attachments'), 1);
    failing.renames.set(path.join(dataDir, RESTORE_RESULT_FILE), 1);
    await expect(resume()).rejects.toThrow(/EIO/);
    const { unpacked } = await record();

    expect(await readdir(path.join(dataDir, BACKUPS_DIR, unpacked))).toContain('database.db');
    replacedIn(await resume());
    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Synthetic Workshop');
  });

  it('never takes a file the backup lacks for one it brought in, before all is set aside', async () => {
    const { file } = await backup();
    db.prepare('UPDATE workshops SET name = ?').run('Changed After The Backup');
    closeDatabase(db);
    await ask(path.basename(file));
    // Cut short with all planned and nothing moved, its database then gone from what it unpacked.
    failing.renamesLeft = 1;
    await expect(resume()).rejects.toThrow(/EIO/);
    failing.renamesLeft = undefined;
    const { unpacked, replaced } = JSON.parse(
      await readFile(path.join(dataDir, RESTORE_FILE), 'utf8'),
    ) as { unpacked: string; replaced: string };
    await rm(path.join(dataDir, BACKUPS_DIR, unpacked, 'database.db'));
    failing.renames.set(path.join(dataDir, BACKUPS_DIR, replaced, DATABASE_FILE), 1);

    expect(await resume()).toEqual({ kind: 'failed' });

    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Changed After The Backup');
  });

  it('refuses to start on a record of a restore it cannot read', async () => {
    closeDatabase(db);
    await writeFile(path.join(dataDir, RESTORE_FILE), '{"phase": "moving"');

    await expect(resume()).rejects.toThrow(/restore\.json in the data folder can't be read/);
  });

  it('never takes a replaced folder that holds files already, and changes nothing', async () => {
    const { file } = await backup();
    closeDatabase(db);
    const taken = path.join(
      dataDir,
      BACKUPS_DIR,
      `replaced-${new Date(NOW + 1).toISOString().replaceAll(':', '-')}`,
    );
    await mkdir(path.join(taken, 'tls'), { recursive: true });

    expect(await restore(file)).toEqual({ kind: 'failed' });

    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Synthetic Workshop');
    expect(await readFile(path.join(dataDir, 'tls', 'server.crt'), 'utf8')).toBe(
      'not a real certificate\n',
    );
    expect(await readdir(taken)).toEqual(['tls']);
  });

  it('never moves a file of the backup over one still in its way, whatever its record says', async () => {
    const { file } = await backup();
    db.prepare('UPDATE workshops SET name = ?').run('Changed After The Backup');
    closeDatabase(db);
    await ask(path.basename(file));
    // Stopped once the record of the moves is written, before the first move.
    failing.renamesLeft = 1;
    await expect(resume()).rejects.toThrow(/EIO/);
    failing.renamesLeft = undefined;
    // A record damaged so that it leaves the database where it is.
    const record = JSON.parse(await readFile(path.join(dataDir, RESTORE_FILE), 'utf8')) as {
      setAside: string[];
    };
    record.setAside = record.setAside.filter((name) => name !== DATABASE_FILE);
    await writeFile(path.join(dataDir, RESTORE_FILE), JSON.stringify(record));

    expect(await resume()).toEqual({ kind: 'failed' });

    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Changed After The Backup');
    expect(await readFile(path.join(dataDir, 'tls', 'server.crt'), 'utf8')).toBe(
      'not a real certificate\n',
    );
  });
});

describe('the manifest', () => {
  it('keeps a manifest that reads back as it was written', async () => {
    const { file, manifest } = await backup();
    const dir = await mkdtemp(path.join(dataDir, 'read-'));
    await tar.x({ file, cwd: dir });

    const read = manifestSchema.parse(
      JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8')),
    );

    expect(read).toEqual(manifest);
  });

  it('refuses, before it parses it, a manifest with more objects or commas than one of its length can hold', () => {
    const parse = vi.spyOn(JSON, 'parse');
    try {
      expect(() => parseManifest(`{"files":[${'{},'.repeat(999)}{}]}`)).toThrow(
        /^its manifest holds 1002 objects and arrays, more than the 96 a manifest of 3011 characters can$/,
      );
      expect(() => parseManifest(`{"files":[${'0,'.repeat(999)}0]}`)).toThrow(
        /^its manifest holds 999 commas, more than the 129 a manifest of 2011 characters can$/,
      );
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  });

  it('counts no brace or comma a string holds, such as the name of a file', () => {
    // JSON.stringify writes its quotes as \", which the count must skip as well.
    const file = {
      path: `attachments/say "${'[{,'.repeat(50)}".jpg`,
      size: 1,
      sha256: '0'.repeat(64),
    };
    const manifest = {
      format: 1,
      appVersion: '1.0.0',
      schemaVersion: 1,
      createdAt: NOW,
      files: [file],
    };

    expect(parseManifest(JSON.stringify(manifest))).toEqual(manifest);
  });

  it('names the first file its manifest lists wrongly, however many there are', () => {
    const file = { path: 'install-id', size: 1, sha256: '0'.repeat(64) };
    const manifest = {
      format: 1,
      appVersion: '1.0.0',
      schemaVersion: 1,
      createdAt: NOW,
      files: Array.from({ length: 1000 }, () => file),
    };

    expect(() => parseManifest(JSON.stringify(manifest))).toThrow(
      /^its manifest can't be read: files\.0\.path: not a path a backup holds$/,
    );
    // Nor does any path or version take more than its share.
    const long = { ...file, path: `attachments/${'a'.repeat(1024)}` };
    expect(() => parseManifest(JSON.stringify({ ...manifest, files: [long] }))).toThrow(
      /^its manifest can't be read: files\.0\.path: /,
    );
    expect(() =>
      parseManifest(JSON.stringify({ ...manifest, files: [], appVersion: 'v'.repeat(101) })),
    ).toThrow(/^its manifest can't be read: appVersion: /);
  });
});
