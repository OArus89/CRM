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
import { link, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as tar from 'tar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANGES_FILE, COPIES_DIR } from '../database/changes.ts';
import { DATABASE_FILE } from '../database/open.ts';
import { createBackup } from './create.ts';
import { BACKUPS_DIR, BackupError, manifestSchema } from './manifest.ts';
import { restoreBackup } from './restore.ts';
import { verifyBackup } from './verify.ts';

/**
 * Failures to inject: how many renames onto a path fail, as a removed drive would make them fail,
 * and the files removed just before a link to them is made.
 */
const failing = vi.hoisted(() => ({
  renames: new Map<string, number>(),
  removedBeforeLink: new Set<string>(),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  const failure = (message: string, code: string) =>
    Promise.reject(Object.assign(new Error(`${code}: ${message}`), { code }));
  return {
    ...actual,
    rename: (from: PathLike, to: PathLike) => {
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
  if (db.open) db.close();
  await rm(dataDir, { recursive: true, force: true });
});

function backup(now = NOW) {
  return createBackup({ db, dataDir, appVersion: '0.1.0-test', now });
}

function restore(file: string, into = dataDir) {
  return restoreBackup(file, { dataDir: into, migrations: MIGRATIONS, now: NOW + 1 });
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

describe('restoreBackup', () => {
  it('restores the database and the files, and the database passes the integrity check (spec §15, case 12)', async () => {
    const { file } = await backup();
    db.prepare('UPDATE workshops SET name = ?').run('Changed After The Backup');
    await writeFile(path.join(dataDir, 'tls', 'server.crt'), 'a certificate issued since\n');
    await writeFile(path.join(dataDir, CHANGES_FILE), '{"changes": []}\n');
    await mkdir(path.join(dataDir, COPIES_DIR));
    await writeFile(path.join(dataDir, COPIES_DIR, 'copy.db'), 'a copy before a change\n');
    closeDatabase(db);

    const { replaced } = await restore(file);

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
    // The server's own files stay, and so do the backups.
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

    const { replaced } = await restore(file);

    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Synthetic Workshop');
    expect(await readFile(path.join(replaced, `${DATABASE_FILE}-wal`))).toEqual(oldWal);
  });

  it('restores onto another machine, whose data folder is empty', async () => {
    const { file } = await backup();
    const otherMachine = await mkdtemp(path.join(os.tmpdir(), 'motoservice-restore-'));
    try {
      await restore(file, otherMachine);

      expect(workshopName(path.join(otherMachine, DATABASE_FILE))).toBe('Synthetic Workshop');
      expect(await readFile(path.join(otherMachine, 'tls', 'ca', 'ca.key'), 'utf8')).toBe(
        'not a real key\n',
      );
    } finally {
      await rm(otherMachine, { recursive: true, force: true });
    }
  });

  it('refuses a backup that fails its check, and changes nothing', async () => {
    const { file } = await backup();
    const tampered = await tamper(file, (dir) =>
      writeFile(path.join(dir, 'tls', 'server.crt'), 'another certificate\n'),
    );
    closeDatabase(db);
    const before = await readdir(dataDir);

    const restoring = restore(tampered);

    await expect(restoring).rejects.toThrow(BackupError);
    await expect(restoring).rejects.toThrow(/tls\/server\.crt is not as it was saved/);
    expect(await readdir(dataDir)).toEqual(before);
    expect(await readdir(path.join(dataDir, BACKUPS_DIR))).toEqual([path.basename(file)]);
    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Synthetic Workshop');
  });

  it("refuses an archive that can't be read, and changes nothing", async () => {
    const { file } = await backup();
    closeDatabase(db);
    const notAnArchive = path.join(dataDir, 'not-an-archive.tar.gz');
    await writeFile(notAnArchive, 'plain text');
    const before = await readdir(dataDir);

    const restoring = restore(notAnArchive);

    await expect(restoring).rejects.toThrow(BackupError);
    await expect(restoring).rejects.toThrow(
      /^not-an-archive\.tar\.gz can't be restored: it can't be read: /,
    );
    expect(await readdir(dataDir)).toEqual(before);
    expect(await readdir(path.join(dataDir, BACKUPS_DIR))).toEqual([path.basename(file)]);
  });

  it('puts back what it set aside when a step fails part way', async () => {
    const { file } = await backup();
    db.prepare('UPDATE workshops SET name = ?').run('Changed After The Backup');
    await writeFile(path.join(dataDir, 'tls', 'server.crt'), 'a certificate issued since\n');
    await writeFile(path.join(dataDir, CHANGES_FILE), '{"changes": []}\n');
    closeDatabase(db);
    const before = await readdir(dataDir);
    // The backup's attachments/ coming in, once its database and tls/ are in place.
    failing.renames.set(path.join(dataDir, 'attachments'), 1);

    await expect(restore(file)).rejects.toThrow(/EIO/);

    expect(await readdir(dataDir)).toEqual(before);
    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Changed After The Backup');
    expect(await readFile(path.join(dataDir, 'tls', 'server.crt'), 'utf8')).toBe(
      'a certificate issued since\n',
    );
    expect(await readFile(path.join(dataDir, CHANGES_FILE), 'utf8')).toBe('{"changes": []}\n');
    expect(await readdir(path.join(dataDir, BACKUPS_DIR))).toEqual([path.basename(file)]);
  });

  it("names what it couldn't put back, which stays set aside", async () => {
    const { file } = await backup();
    closeDatabase(db);
    // The attachments coming in, then the old ones going back.
    failing.renames.set(path.join(dataDir, 'attachments'), 2);

    const restoring = restore(file);

    await expect(restoring).rejects.toThrow(
      /failed part way, and attachments couldn't be put right/,
    );
    const [replaced] = (await readdir(path.join(dataDir, BACKUPS_DIR))).filter((name) =>
      name.startsWith('replaced-'),
    );
    expect(replaced).toBeDefined();
    expect(
      await readFile(
        path.join(dataDir, BACKUPS_DIR, replaced ?? '', 'attachments', 'ab', 'photo.jpg'),
      ),
    ).toEqual(PHOTO);
    expect(workshopName(path.join(dataDir, DATABASE_FILE))).toBe('Synthetic Workshop');
  });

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
