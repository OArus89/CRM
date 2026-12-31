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
import { rmSync, statSync, writeFileSync, type PathLike } from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import { copyFile, link, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as tar from 'tar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANGES_FILE, COPIES_DIR } from '../database/changes.ts';
import { DATABASE_FILE } from '../database/open.ts';
import { createBackup } from './create.ts';
import { BACKUPS_DIR, manifestSchema } from './manifest.ts';
import {
  completeRestore,
  readRestoreResult,
  requestRestore,
  RESTORE_FILE,
  RESTORE_RESULT_FILE,
  resumeRestore,
  type ResumedRestore,
} from './restore.ts';
import { verifyBackup } from './verify.ts';

/**
 * Failures to inject: how many renames onto a path fail, as a removed drive would make them fail,
 * and the files removed just before a link to them is made.
 */
const failing = vi.hoisted(() => ({
  renames: new Map<string, number>(),
  removedBeforeLink: new Set<string>(),
  /** How many renames succeed before every one fails, as once the power goes; all, if undefined. */
  renamesLeft: undefined as number | undefined,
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
      return failure(`i/o error, rename to ${String(to)}`, 'EIO');
    },
    link: (from: PathLike, to: PathLike) =>
      failing.removedBeforeLink.has(String(from))
        ? failure(`no such file or directory, link ${String(from)}`, 'ENOENT')
        : actual.link(from, to),
  };
});

const MIGRATIONS = loadMigrations(MIGRATIONS_DIR);
const NOW = Date.UTC(2026, 11, 31, 8, 15, 0);
const PHOTO = Buffer.alloc(70_000, 7);

let dataDir: string;
let db: Sqlite;

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-backup-'));
  db = openDatabase(path.join(dataDir, DATABASE_FILE));
  applyMigrations(db, planMigrations(db, MIGRATIONS), NOW);
  db.prepare(
    'INSERT INTO workshops (id, name, timezone, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('w1', 'Synthetic Workshop', 'Europe/Moscow', 'RUB', NOW, NOW);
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
  if (db.open) db.close();
  await rm(dataDir, { recursive: true, force: true });
});

function backup(now = NOW) {
  return createBackup({ db, dataDir, appVersion: '0.1.0-test', now });
}

/** A request for the backup NAME in backups/, from a user who has revoked a device since. */
function request(name: string) {
  return {
    backup: name,
    requestedAt: NOW + 1,
    requestedBy: { userId: 'u1', deviceId: 'd1' },
    carryOver: {
      revokedDevices: [{ id: 'd9', revokedAt: NOW }],
      deactivatedUsers: ['u9'],
      requestingDevice: {
        id: 'd1',
        kind: 'pc' as const,
        name: 'Front desk',
        credentialHash: 'hash-d1',
        lastSeenAt: NOW - 1,
        createdAt: NOW - 2,
      },
    },
  };
}

function quietLog() {
  return { info: vi.fn<(message: string) => void>(), warn: vi.fn<(message: string) => void>() };
}

/** A start of the server in the data folder INTO: it carries through what restore is asked for. */
function resume(into = dataDir, log = quietLog()) {
  return resumeRestore({ dataDir: into, migrations: MIGRATIONS, clock: () => NOW + 2, log });
}

/** Restores the backup FILE into the data folder INTO: asks for it, then starts the server. */
async function restore(file: string, into = dataDir, log = quietLog()): Promise<ResumedRestore> {
  const backupsDir = path.join(into, BACKUPS_DIR);
  await mkdir(backupsDir, { recursive: true });
  if (path.dirname(file) !== backupsDir)
    await copyFile(file, path.join(backupsDir, path.basename(file)));
  await requestRestore(into, request(path.basename(file)));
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

  it('refuses links and paths outside, and extracts none of them', async () => {
    const evil = path.join(dataDir, 'evil.tar.gz');
    // preservePaths, so that /rooted stays rooted in the archive.
    await tar.c({ file: evil, gzip: true, preservePaths: true }, [
      new tar.WriteEntry({ path: 'manifest.json', mode: 0o644 }, '{}'),
      new tar.WriteEntry({ path: 'tls/ca', type: 'SymbolicLink', linkpath: '/etc' }),
      new tar.WriteEntry({ path: 'attachments/hard', type: 'Link', linkpath: 'manifest.json' }),
      new tar.WriteEntry({ path: '../escaped', mode: 0o644 }, 'outside'),
      new tar.WriteEntry({ path: '/rooted', mode: 0o644 }, 'rooted'),
      new tar.WriteEntry({ path: 'install-id', mode: 0o644 }, 'not a backup file'),
    ]);

    const { problems } = await check(evil);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^it holds what no backup holds: /);
    for (const entry of ['tls/ca', 'attachments/hard', '../escaped', 'rooted', 'install-id']) {
      expect(problems[0]).toContain(entry);
    }
    // Where ../escaped would have gone from the scratch folder.
    await expect(readFile(path.join(dataDir, 'escaped'))).rejects.toThrow(/ENOENT/);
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
    expect(problems[0]).toMatch(/^its manifest is missing or can't be read: /);
  });
});

describe('restoring a backup', () => {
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

  it('refuses a backup that fails its check, changes nothing, and says so', async () => {
    const { file } = await backup();
    const tampered = await tamper(file, (dir) =>
      writeFile(path.join(dir, 'tls', 'server.crt'), 'another certificate\n'),
    );
    closeDatabase(db);
    const before = await readdir(dataDir);
    const log = quietLog();

    expect(await restore(tampered, dataDir, log)).toEqual({ kind: 'failed' });

    expect((await readdir(dataDir)).sort()).toEqual([...before, RESTORE_RESULT_FILE].sort());
    expect((await readdir(path.join(dataDir, BACKUPS_DIR))).sort()).toEqual(
      [path.basename(file), 'tampered.tar.gz'].sort(),
    );
    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Synthetic Workshop');
    expect(await readRestoreResult(dataDir)).toEqual({
      at: NOW + 2,
      backup: 'tampered.tar.gz',
      outcome: 'failed',
      reason: 'check-failed',
    });
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /tampered\.tar\.gz can't be restored, and nothing changed: .*tls\/server\.crt is not as it was saved/,
      ),
    );
  });

  it("refuses an archive that can't be read, and changes nothing", async () => {
    const { file } = await backup();
    closeDatabase(db);
    const notAnArchive = path.join(dataDir, 'not-an-archive.tar.gz');
    await writeFile(notAnArchive, 'plain text');
    const before = await readdir(dataDir);

    expect(await restore(notAnArchive)).toEqual({ kind: 'failed' });

    expect((await readdir(dataDir)).sort()).toEqual([...before, RESTORE_RESULT_FILE].sort());
    expect((await readdir(path.join(dataDir, BACKUPS_DIR))).sort()).toEqual(
      [path.basename(file), 'not-an-archive.tar.gz'].sort(),
    );
    expect((await readRestoreResult(dataDir))?.reason).toBe('check-failed');
  });

  it('fails, changing nothing, when the backup is gone by the time the server starts', async () => {
    closeDatabase(db);
    await requestRestore(dataDir, request('motoservice-2026-12-01T00-00-00.000Z.tar.gz'));

    expect(await resume()).toEqual({ kind: 'failed' });

    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Synthetic Workshop');
    expect((await readRestoreResult(dataDir))?.reason).toBe('failed');
    await expect(readFile(path.join(dataDir, RESTORE_FILE))).rejects.toThrow(/ENOENT/);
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
      await requestRestore(dataDir, request(path.basename(file)));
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

  it('hands on the restored state until the restore is completed, then forgets it', async () => {
    const { file } = await backup();
    closeDatabase(db);
    await requestRestore(dataDir, request(path.basename(file)));
    const first = await resume();
    const log = quietLog();

    // A start that stopped before the restored database finished it.
    expect(await resume()).toEqual(first);
    if (first.kind !== 'restored') throw new Error('Not restored');
    await completeRestore(dataDir, first.state, log);

    expect(await resume()).toEqual({ kind: 'none' });
    expect(await readRestoreResult(dataDir)).toEqual({
      at: NOW + 2,
      backup: path.basename(file),
      outcome: 'restored',
      reason: null,
    });
    expect(first.state).toMatchObject({
      backup: path.basename(file),
      requestedAt: NOW + 1,
      requestedBy: { userId: 'u1', deviceId: 'd1' },
      carryOver: {
        revokedDevices: [{ id: 'd9', revokedAt: NOW }],
        deactivatedUsers: ['u9'],
        requestingDevice: {
          id: 'd1',
          kind: 'pc',
          name: 'Front desk',
          credentialHash: 'hash-d1',
          lastSeenAt: NOW - 1,
          createdAt: NOW - 2,
        },
      },
      restoredAt: NOW + 2,
    });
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
    await completeRestore(dataDir, restored.state, log);

    const left = (await readdir(path.join(dataDir, BACKUPS_DIR))).filter((name) =>
      name.startsWith('replaced-'),
    );
    expect(left.sort()).toEqual([older[1], older[2], restored.state.replaced].sort());
    expect(log.info).toHaveBeenCalledWith(
      `Deleted backups/${older[0]}, what an older restore replaced`,
    );
  });

  it('asks for one restore at a time', async () => {
    const { file } = await backup();
    await requestRestore(dataDir, request(path.basename(file)));

    await expect(requestRestore(dataDir, request(path.basename(file)))).rejects.toThrow(
      /already asked for/,
    );
  });

  it('puts all back when what it unpacked is gone, rather than read the moves as done', async () => {
    const { file } = await backup();
    db.prepare('UPDATE workshops SET name = ?').run('Changed After The Backup');
    closeDatabase(db);
    await requestRestore(dataDir, request(path.basename(file)));
    // Stopped once all is set aside, before the backup's database comes in.
    failing.renamesLeft = 4;
    await expect(resume()).rejects.toThrow(/couldn't be put right/);
    failing.renamesLeft = undefined;
    const { unpacked } = JSON.parse(await readFile(path.join(dataDir, RESTORE_FILE), 'utf8')) as {
      unpacked: string;
    };
    await rm(path.join(dataDir, BACKUPS_DIR, unpacked), { recursive: true });

    expect(await resume()).toEqual({ kind: 'failed' });

    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Changed After The Backup');
    expect(await readFile(path.join(dataDir, 'attachments', 'ab', 'photo.jpg'))).toEqual(PHOTO);
  });

  it('keeps what it unpacked until the failure is recorded, so that a start cut short can go on', async () => {
    const { file } = await backup();
    db.prepare('UPDATE workshops SET name = ?').run('Changed After The Backup');
    closeDatabase(db);
    await requestRestore(dataDir, request(path.basename(file)));
    // The attachments coming in, then the record that the restore failed.
    failing.renames.set(path.join(dataDir, 'attachments'), 1);
    failing.renames.set(path.join(dataDir, RESTORE_RESULT_FILE), 1);
    await expect(resume()).rejects.toThrow(/EIO/);
    const { unpacked } = JSON.parse(await readFile(path.join(dataDir, RESTORE_FILE), 'utf8')) as {
      unpacked: string;
    };

    expect(await readdir(path.join(dataDir, BACKUPS_DIR, unpacked))).toContain('database.db');
    replacedIn(await resume());
    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Synthetic Workshop');
  });

  it('never takes a file the backup lacks for one it brought in, before all is set aside', async () => {
    const { file } = await backup();
    db.prepare('UPDATE workshops SET name = ?').run('Changed After The Backup');
    closeDatabase(db);
    await requestRestore(dataDir, request(path.basename(file)));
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
    await requestRestore(dataDir, request(path.basename(file)));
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
});
