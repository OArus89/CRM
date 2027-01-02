import type { BackupOutcome } from '@motoservice/api';
import {
  applyMigrations,
  loadMigrations,
  MIGRATIONS_DIR,
  openDatabase,
  planMigrations,
  type Sqlite,
} from '@motoservice/db';
import { createReadStream } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  truncate,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATABASE_FILE } from '../database/open.ts';
import { BACKUPS_DIR, backupFileName, backupTimeOf } from './manifest.ts';
import { RESTORE_FILE } from './restore.ts';
import {
  backupsToDelete,
  dailyBackupDue,
  isoWeek,
  startBackups,
  type Backups,
  type BackupsOptions,
} from './schedule.ts';

/** An instant, given as the clock in Moscow shows it: three hours ahead of UTC, all year. */
function moscow(date: string, hour: number, minute = 0): number {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return Date.UTC(year, month - 1, day, hour - 3, minute);
}

describe('dailyBackupDue', () => {
  const due = (now: number, newest: number | undefined) =>
    dailyBackupDue(now, newest, 'Europe/Moscow', 3);

  it('is due at once on a server with no backup', () => {
    expect(due(moscow('2026-12-31', 14), undefined)).toBe(true);
  });

  it('is due once the clock has struck the hour since the newest backup', () => {
    const lastNight = moscow('2026-12-30', 3, 10);

    expect(due(moscow('2026-12-31', 2, 59), lastNight)).toBe(false);
    expect(due(moscow('2026-12-31', 3), lastNight)).toBe(true);
    expect(due(moscow('2026-12-31', 15), lastNight)).toBe(true);
  });

  it('counts a backup made since the hour, such as one on demand, as the day’s', () => {
    expect(due(moscow('2026-12-31', 15), moscow('2026-12-31', 3, 0))).toBe(false);
    expect(due(moscow('2026-12-31', 15), moscow('2026-12-31', 11, 30))).toBe(false);
    expect(due(moscow('2026-12-31', 15), moscow('2026-12-31', 2, 59))).toBe(true);
  });

  it('makes up a day missed while the server was off, once it is back', () => {
    expect(due(moscow('2026-12-31', 1), moscow('2026-12-29', 3, 10))).toBe(true);
    expect(due(moscow('2026-12-31', 1), moscow('2026-12-30', 3, 10))).toBe(false);
  });

  it('counts the day by the workshop’s clock, not by UTC', () => {
    // At 04:00 in Moscow, a backup made at 01:00 came before the day's 03:00. In UTC it is
    // 01:00, and the backup, made at 22:00 the day before, came after that day's 03:00.
    const now = moscow('2026-12-31', 4);
    const newest = moscow('2026-12-31', 1);

    expect(dailyBackupDue(now, newest, 'Europe/Moscow', 3)).toBe(true);
    expect(dailyBackupDue(now, newest, 'UTC', 3)).toBe(false);
  });
});

describe('dailyBackupDue at other hours and in other zones', () => {
  it('takes the hour it is given, midnight being hour 0', () => {
    // Made yesterday at 23:30 in UTC.
    const yesterday = Date.UTC(2026, 11, 30, 23, 30);

    expect(dailyBackupDue(Date.UTC(2026, 11, 31, 0, 0), yesterday, 'UTC', 0)).toBe(true);
    expect(dailyBackupDue(Date.UTC(2026, 11, 31, 22, 59), yesterday, 'UTC', 23)).toBe(false);
    expect(dailyBackupDue(Date.UTC(2026, 11, 31, 23, 0), yesterday, 'UTC', 23)).toBe(true);
  });

  it('is due once on the night the clocks go forward past 03:00, and once when they go back', () => {
    // In Helsinki, 03:00 never comes on 2026-03-29: the clock goes from 02:59 to 04:00, at 01:00
    // UTC. On 2026-10-25 it shows 03:00 to 03:59 twice, from 00:00 to 02:00 UTC.
    const zone = 'Europe/Helsinki';
    const before = Date.UTC(2026, 2, 28, 12);

    expect(dailyBackupDue(Date.UTC(2026, 2, 29, 0, 59), before, zone, 3)).toBe(false);
    expect(dailyBackupDue(Date.UTC(2026, 2, 29, 1, 0), before, zone, 3)).toBe(true);
    const madeAt = Date.UTC(2026, 9, 25, 0, 10);
    expect(dailyBackupDue(Date.UTC(2026, 9, 25, 1, 30), madeAt, zone, 3)).toBe(false);
  });

  it('counts the day far from UTC, ahead and behind', () => {
    // 03:00 on 2027-01-01 in Kiritimati, UTC+14, is 13:00 on 2026-12-31 in UTC. In Pago Pago,
    // UTC-11, 03:00 on 2026-12-31 is 14:00 in UTC.
    const lastWeek = Date.UTC(2026, 11, 24);

    expect(
      dailyBackupDue(
        Date.UTC(2026, 11, 31, 12, 59),
        Date.UTC(2026, 11, 30, 13),
        'Pacific/Kiritimati',
        3,
      ),
    ).toBe(false);
    expect(
      dailyBackupDue(
        Date.UTC(2026, 11, 31, 13, 0),
        Date.UTC(2026, 11, 30, 13),
        'Pacific/Kiritimati',
        3,
      ),
    ).toBe(true);
    expect(dailyBackupDue(Date.UTC(2026, 11, 31, 13, 59), lastWeek, 'Pacific/Pago_Pago', 3)).toBe(
      true,
    );
    expect(
      dailyBackupDue(
        Date.UTC(2026, 11, 31, 13, 59),
        Date.UTC(2026, 11, 30, 14),
        'Pacific/Pago_Pago',
        3,
      ),
    ).toBe(false);
    expect(
      dailyBackupDue(
        Date.UTC(2026, 11, 31, 14, 0),
        Date.UTC(2026, 11, 30, 14),
        'Pacific/Pago_Pago',
        3,
      ),
    ).toBe(true);
  });
});

describe('isoWeek', () => {
  it('starts weeks on Monday and gives a week the year of its Thursday', () => {
    expect(isoWeek('2026-12-27')).toBe('2026-W52');
    expect(isoWeek('2026-12-28')).toBe('2026-W53');
    expect(isoWeek('2027-01-03')).toBe('2026-W53');
    expect(isoWeek('2027-01-04')).toBe('2027-W01');
    expect(isoWeek('2024-12-30')).toBe('2025-W01');
    expect(isoWeek('2026-01-01')).toBe('2026-W01');
  });
});

describe('backupsToDelete', () => {
  const dates = (times: readonly number[]) =>
    times.map((time) => new Date(time + 3 * 3_600_000).toISOString().slice(0, 10)).sort();

  it('keeps the newest of the last 14 days, and of each of the last 8 weeks', () => {
    // A backup at 03:00 every day, from 2026-12-02 to 2026-12-31, a Thursday.
    const times = Array.from({ length: 30 }, (_, index) =>
      moscow(`2026-12-${String(index + 2).padStart(2, '0')}`, 3),
    );

    const deleted = backupsToDelete(times, 'Europe/Moscow');

    const kept = times.filter((time) => !deleted.includes(time));
    expect(dates(kept)).toEqual([
      // The newest of weeks 49 and 50.
      '2026-12-06',
      '2026-12-13',
      // The last 14 days, which hold the newest of weeks 51 to 53.
      ...Array.from({ length: 14 }, (_, index) => `2026-12-${String(index + 18)}`),
    ]);
  });

  it('counts the weeks across a new year', () => {
    // From 2026-12-14 to 2027-01-17, a backup every day: weeks 2026-W51 to 2027-W02. Week
    // 2026-W53 runs from 2026-12-28 to 2027-01-03, and is one week.
    const times = Array.from(
      { length: 35 },
      (_, index) => moscow('2026-12-14', 3) + index * 86_400_000,
    );

    const deleted = backupsToDelete(times, 'Europe/Moscow', { daily: 3, weekly: 4 });

    expect(dates(times.filter((time) => !deleted.includes(time)))).toEqual([
      '2026-12-27',
      '2027-01-03',
      '2027-01-10',
      '2027-01-15',
      '2027-01-16',
      '2027-01-17',
    ]);
  });

  it('keeps only the newest backup of a day', () => {
    const times = [moscow('2026-12-31', 3), moscow('2026-12-31', 11), moscow('2026-12-31', 16)];

    expect(backupsToDelete(times, 'Europe/Moscow')).toEqual([times[1], times[0]]);
  });

  it('never deletes all the backups of a server that was off for long', () => {
    const old = Array.from({ length: 20 }, (_, index) =>
      moscow(`2026-08-${String(index + 1).padStart(2, '0')}`, 3),
    );
    const times = [...old, moscow('2026-12-31', 3)];

    const deleted = backupsToDelete(times, 'Europe/Moscow');

    // Today's and the 13 newest days of August stay, August 8 to 20, and the newest of the week
    // before them: August 1 and 2 are a Saturday and a Sunday.
    expect(dates(times.filter((time) => !deleted.includes(time)))).toEqual([
      '2026-08-02',
      ...Array.from({ length: 13 }, (_, index) => `2026-08-${String(index + 8).padStart(2, '0')}`),
      '2026-12-31',
    ]);
  });

  it('counts days by the workshop’s clock', () => {
    // Both on 2026-12-31 in UTC, but a day apart in Moscow.
    const times = [Date.UTC(2026, 11, 31, 20, 0), Date.UTC(2026, 11, 31, 22, 0)];

    expect(backupsToDelete(times, 'UTC')).toEqual([times[0]]);
    expect(backupsToDelete(times, 'Europe/Moscow')).toEqual([]);
  });
});

// Each test waits for real backups, which take a while on a busy machine.
describe('startBackups', { timeout: 30_000 }, () => {
  const MIGRATIONS = loadMigrations(MIGRATIONS_DIR);
  const MiB = 1024 * 1024;
  const eventually = (check: () => void) => vi.waitFor(check, { timeout: 10_000 });
  const NOW = moscow('2026-12-31', 9);
  let dataDir: string;
  let backupsDir: string;
  let db: Sqlite;
  let backups: Backups | undefined;
  const logged: string[] = [];
  /** The clock: a second later at each reading, as two backups are always apart. */
  let now = NOW;
  let clockReadings = 0;

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-schedule-'));
    backupsDir = path.join(dataDir, BACKUPS_DIR);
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
    logged.length = 0;
    now = NOW;
    clockReadings = 0;
  });

  afterEach(async () => {
    await backups?.stop();
    backups = undefined;
    db.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  function start(options: Partial<BackupsOptions> = {}): Backups {
    backups = startBackups({
      db,
      dataDir,
      appVersion: '0.1.0-test',
      migrations: MIGRATIONS,
      log: {
        info: (message) => logged.push(message),
        warn: (message) => logged.push(`warn: ${message}`),
      },
      clock: () => {
        clockReadings += 1;
        return (now += 1000);
      },
      firstCheckAfterMs: 3_600_000,
      checkEveryMs: 3_600_000,
      ...options,
    });
    return backups;
  }

  const namesInBackups = async () => (await readdir(backupsDir)).sort();

  /** The name of the backup CREATING made; it fails the test when it made none. */
  const madeName = async (creating: Promise<BackupOutcome>): Promise<string> => {
    const outcome = await creating;
    if (outcome.kind !== 'made') throw new Error(`No backup was made: ${outcome.kind}`);
    return outcome.backup.name;
  };

  /** How CREATING failed; it fails the test when it didn't. */
  const failureOf = async (creating: Promise<BackupOutcome>) => {
    const outcome = await creating;
    if (outcome.kind !== 'failed') throw new Error(`The backup did not fail: ${outcome.kind}`);
    const { reason, error } = outcome;
    return { reason, message: error instanceof Error ? error.message : String(error) };
  };

  it('removes what an interrupted backup left, and nothing else', async () => {
    await mkdir(path.join(backupsDir, '.staging-a1b2c3', 'tls'), { recursive: true });
    await mkdir(path.join(backupsDir, '.unpack-d4e5f6'));
    await mkdir(path.join(backupsDir, '.upload-g7h8i9'));
    await writeFile(path.join(backupsDir, '.upload-g7h8i9', 'archive.tar.gz'), 'half a backup');
    const older = backupFileName(moscow('2026-12-30', 3));
    await writeFile(path.join(backupsDir, older), 'an older backup');
    await mkdir(path.join(backupsDir, 'database'));
    await writeFile(path.join(backupsDir, 'kept-by-the-owner.txt'), 'notes');

    await start().stop();

    expect(await namesInBackups()).toEqual(['database', 'kept-by-the-owner.txt', older]);
  });

  it('makes the day’s backup at the first check when it is due', async () => {
    start({ firstCheckAfterMs: 0 });

    // Logged once it passed its check.
    await eventually(() => {
      expect(logged).toContainEqual(expect.stringMatching(/^Made the backup motoservice-/));
    });
    expect(
      (await namesInBackups()).filter((name) => backupTimeOf(name) !== undefined),
    ).toHaveLength(1);
  });

  it('makes none at the first check while the newest is the day’s', async () => {
    await mkdir(backupsDir);
    const today = backupFileName(moscow('2026-12-31', 3, 5));
    await writeFile(path.join(backupsDir, today), 'today’s backup');
    start({ firstCheckAfterMs: 0 });
    // The check reads the clock first; stopping then waits for the check to end.
    await eventually(() => {
      expect(clockReadings).toBeGreaterThan(0);
    });

    await backups?.stop();

    expect(await namesInBackups()).toEqual([today]);
  });

  it('makes no scheduled backup before the setup, which would restore nothing', async () => {
    db.prepare('UPDATE users SET must_change_password = 1').run();
    start({ firstCheckAfterMs: 0 });
    await eventually(() => {
      expect(clockReadings).toBeGreaterThan(0);
    });

    await backups?.stop();

    // Nor did it start one: the folder comes with the first.
    await expect(readdir(backupsDir)).rejects.toThrow(/ENOENT/);
  });

  it('in safe mode makes no backup, scheduled or on demand, but lists and restores the ones it keeps', async () => {
    const name = await madeName(start().create());
    await backups?.stop();
    const restart = vi.fn<() => void>();
    const safe = start({ firstCheckAfterMs: 0, safeMode: true, restart });
    // A day later, when the schedule would make one.
    now += 24 * 3_600_000;

    expect(await safe.create()).toEqual({ kind: 'stopped' });
    expect((await safe.list()).map((backup) => backup.name)).toEqual([name]);
    expect(
      await safe.requestRestore(name, {
        requestedBy: null,
        newDevice: {
          id: 'office',
          kind: 'pc',
          name: 'Office PC',
          credentialHash: 'hash-office',
          lastSeenAt: null,
          createdAt: now,
        },
      }),
    ).toEqual({ kind: 'requested' });
    await safe.stop();

    expect((await namesInBackups()).filter((file) => backupTimeOf(file) !== undefined)).toEqual([
      name,
    ]);
    expect(JSON.parse(await readFile(path.join(dataDir, RESTORE_FILE), 'utf8'))).toMatchObject({
      requestedBy: null,
      newDevice: { id: 'office', name: 'Office PC' },
    });
  });

  it('takes in a backup sent to it, in safe mode too, and lists it; takes none in once a restore is asked for, or once it stops', async () => {
    const name = await madeName(start().create());
    await backups?.stop();
    // Out of the folder, as a PC keeps a download of it.
    const kept = path.join(dataDir, 'kept.tar.gz');
    await rename(path.join(backupsDir, name), kept);
    const { size } = await stat(kept);
    const safe = start({ safeMode: true, restart: vi.fn<() => void>() });

    expect(await safe.receive(createReadStream(kept), size)).toEqual({
      kind: 'received',
      backup: { name, createdAt: backupTimeOf(name), size },
    });
    expect((await safe.list()).map((backup) => backup.name)).toEqual([name]);
    // Nothing of its arrival stays.
    expect(await namesInBackups()).toEqual([name]);
    expect(await safe.receive(Readable.from([Buffer.from('not a backup')]), 12)).toEqual({
      kind: 'damaged',
    });
    expect(logged).toContainEqual(
      expect.stringMatching(/^warn: A backup sent to the server was not taken in: /),
    );

    expect(
      await safe.requestRestore(name, {
        requestedBy: null,
        newDevice: {
          id: 'office',
          kind: 'pc',
          name: 'Office PC',
          credentialHash: 'hash-office',
          lastSeenAt: null,
          createdAt: now,
        },
      }),
    ).toEqual({ kind: 'requested' });
    const meanwhile = createReadStream(kept);
    expect(await safe.receive(meanwhile, size)).toEqual({ kind: 'pending' });
    // Left as it is, so that the PC can be answered.
    expect(meanwhile.destroyed).toBe(false);
    meanwhile.destroy();
    await safe.stop();
    const after = createReadStream(kept);
    expect(await safe.receive(after, size)).toEqual({ kind: 'stopped' });
    after.destroy();
  });

  it('takes in no backup whose file was still arriving when a restore was asked for', async () => {
    const first = start();
    const arriving = await madeName(first.create());
    // Out of the folder before the next, which would prune it.
    const kept = path.join(dataDir, 'kept.tar.gz');
    await rename(path.join(backupsDir, arriving), kept);
    const other = await madeName(first.create());
    await first.stop();
    const bytes = await readFile(kept);
    const safe = start({ safeMode: true, restart: vi.fn<() => void>() });
    const source = new PassThrough();
    const outcome = safe.receive(source, bytes.length);
    source.write(bytes.subarray(0, 1000));

    expect(
      await safe.requestRestore(other, {
        requestedBy: null,
        newDevice: {
          id: 'office',
          kind: 'pc',
          name: 'Office PC',
          credentialHash: 'hash-office',
          lastSeenAt: null,
          createdAt: now,
        },
      }),
    ).toEqual({ kind: 'requested' });
    source.end(bytes.subarray(1000));
    // The server restarts to restore the other, and would never restore this one.
    expect(await outcome).toEqual({ kind: 'pending' });
    // Beside the other, nothing but what the restore unpacked for the restart.
    expect((await namesInBackups()).filter((name) => !name.startsWith('.unpack-'))).toEqual([
      other,
    ]);
    await safe.stop();
  });

  it('makes one on demand, checks it, and prunes the old ones after it', async () => {
    // A backup every day at 03:00 for the 20 days before.
    await mkdir(backupsDir);
    const older = Array.from(
      { length: 20 },
      (_, index) => moscow('2026-12-11', 3) + index * 86_400_000,
    );
    for (const time of older) await writeFile(path.join(backupsDir, backupFileName(time)), 'old');

    const name = await madeName(start().create());

    const all = [...older, backupTimeOf(name) ?? 0];
    const deleted = backupsToDelete(all, 'Europe/Moscow');
    expect(deleted.length).toBeGreaterThan(0);
    expect(await namesInBackups()).toEqual(
      all
        .filter((time) => !deleted.includes(time))
        .map(backupFileName)
        .sort(),
    );
    expect(logged).toContainEqual(expect.stringMatching(/^Deleted the old backup motoservice-/));
  });

  it('names no backup that fails its check, says why, and keeps the old ones', async () => {
    await mkdir(backupsDir);
    const older = Array.from(
      { length: 20 },
      (_, index) => moscow('2026-12-11', 3) + index * 86_400_000,
    );
    for (const time of older) await writeFile(path.join(backupsDir, backupFileName(time)), 'old');
    // A server that knows fewer migrations than its database holds: every backup fails its check.
    const failure = await failureOf(start({ migrations: MIGRATIONS.slice(0, -1) }).create());

    expect(failure.reason).toBe('check-failed');
    expect(failure.message).toMatch(/^The backup failed its check: .*newer than this server's/);
    expect(await namesInBackups()).toEqual(older.map(backupFileName).sort());
  });

  it('makes none without room on the disk for it and its check, and deletes nothing for too little', async () => {
    // The pruning would delete some of these after a backup, but they would free too little.
    await mkdir(backupsDir);
    const older = Array.from(
      { length: 20 },
      (_, index) => moscow('2026-12-11', 3) + index * 86_400_000,
    );
    for (const time of older) await writeFile(path.join(backupsDir, backupFileName(time)), 'old');

    const running = start({ freeBytes: () => Promise.resolve(500 * MiB) });
    const failure = await failureOf(running.create());

    expect(failure.reason).toBe('no-space');
    expect(failure.message).toMatch(
      /^There is too little free disk space for a backup: 500 MiB free, 51\d MiB needed$/,
    );
    expect(await namesInBackups()).toEqual(older.map(backupFileName).sort());
    // Made on demand, it holds back no scheduled backup.
    const { lastFailure, retryAt } = running.status();
    expect(lastFailure?.reason).toBe('no-space');
    expect(retryAt).toBeNull();
  });

  it('waits longer after each failed day’s backup, and goes back to the schedule once one is made', async () => {
    let roomy = false;
    let attempts = 0;
    start({
      firstCheckAfterMs: 0,
      checkEveryMs: 5,
      freeBytes: () => {
        attempts += 1;
        return Promise.resolve(roomy ? Number.POSITIVE_INFINITY : 0);
      },
    });
    const failures = () =>
      logged.filter((line) => line.startsWith("warn: The day's backup failed"));

    // Many checks, one try: the next waits an hour.
    await eventually(() => expect(clockReadings).toBeGreaterThan(20));
    expect(attempts).toBe(1);
    expect(failures()).toEqual([
      expect.stringMatching(/too little free disk space.*; it is tried again in 1 h$/),
    ]);
    // An hour on, it tries again, then waits two.
    now += 3_600_000;
    await eventually(() => expect(attempts).toBe(2));
    await eventually(() => expect(failures()).toHaveLength(2));
    expect(failures()[1]).toMatch(/; it is tried again in 2 h$/);
    // Two hours on, with room again, the backup is made.
    roomy = true;
    now += 2 * 3_600_000;
    await eventually(() => {
      expect(logged).toContainEqual(expect.stringMatching(/^Made the backup /));
    });
    expect(attempts).toBe(3);
    // The next failure, a day on, waits an hour again.
    roomy = false;
    now += 86_400_000;
    await eventually(() => expect(failures()).toHaveLength(3));
    expect(failures()[2]).toMatch(/; it is tried again in 1 h$/);
  });

  it('makes the day’s backup in spite of one dated ahead of the clock, and leaves that one alone', async () => {
    await mkdir(backupsDir);
    const ahead = backupFileName(moscow('2027-01-01', 12));
    await writeFile(path.join(backupsDir, ahead), 'made while the clock was a day ahead');
    start({ firstCheckAfterMs: 0 });

    await eventually(() => {
      expect(logged).toContainEqual(expect.stringMatching(/^Made the backup /));
    });

    expect(
      (await namesInBackups()).filter((name) => backupTimeOf(name) !== undefined),
    ).toHaveLength(2);
    expect(await namesInBackups()).toContain(ahead);
    expect(
      logged.filter((line) => line.includes(`The backup ${ahead} is dated ahead of the clock`)),
    ).toHaveLength(1);
  });

  it('ends a wait set while the clock was ahead once the clock is set back, and still doubles the next', async () => {
    let roomy = false;
    let attempts = 0;
    now += 86_400_000;
    start({
      firstCheckAfterMs: 0,
      checkEveryMs: 5,
      freeBytes: () => {
        attempts += 1;
        return Promise.resolve(roomy ? Number.POSITIVE_INFINITY : 0);
      },
    });
    await eventually(() => {
      expect(logged).toContainEqual(
        expect.stringMatching(/^warn: The day's backup failed: .*; it is tried again in 1 h$/),
      );
    });

    // The clock is put right, a day back: the wait no longer holds, and the next is twice as long.
    now -= 86_400_000;
    await eventually(() => {
      expect(logged).toContainEqual(
        expect.stringMatching(/^warn: The day's backup failed: .*; it is tried again in 2 h$/),
      );
    });
    expect(attempts).toBe(2);
    // Then, with room again, the backup is made once that wait is over.
    roomy = true;
    now += 2 * 3_600_000;

    await eventually(() => {
      expect(logged).toContainEqual(expect.stringMatching(/^Made the backup /));
    });
    expect(attempts).toBe(3);
  });

  it('keeps a good backup when an old one can’t be deleted, and says so', async () => {
    await mkdir(backupsDir);
    const older = Array.from(
      { length: 20 },
      (_, index) => moscow('2026-12-11', 3) + index * 86_400_000,
    );
    for (const time of older) await writeFile(path.join(backupsDir, backupFileName(time)), 'old');
    // The oldest, which the pruning deletes, is a folder: rm refuses it.
    const stuck = backupFileName(moscow('2026-12-11', 3));
    await rm(path.join(backupsDir, stuck));
    await mkdir(path.join(backupsDir, stuck));

    const name = await madeName(start().create());

    expect(await namesInBackups()).toEqual(expect.arrayContaining([name, stuck]));
    expect(logged).toContainEqual(
      expect.stringMatching(
        new RegExp(`^warn: The old backup ${stuck.replaceAll('.', '\\.')} can't be deleted: `),
      ),
    );
    expect(logged).toContainEqual(
      `Deleted the old backup ${backupFileName(moscow('2026-12-12', 3))}`,
    );
  });

  it('makes room for a backup by deleting first what the pruning would delete after it', async () => {
    await mkdir(backupsDir);
    const older = Array.from(
      { length: 20 },
      (_, index) => moscow('2026-12-11', 3) + index * 86_400_000,
    );
    for (const time of older) {
      const name = path.join(backupsDir, backupFileName(time));
      await writeFile(name, 'old');
      // As large as it counts, though it takes no room on a disk that leaves holes.
      await truncate(name, 16 * MiB);
    }
    // Short by twice the data, which one old backup makes up for: the disk gains what each held.
    const names = older.map(backupFileName);
    const freeBytes = async () => {
      const present = new Set(await readdir(backupsDir));
      return 512 * MiB + names.filter((name) => !present.has(name)).length * 16 * MiB;
    };
    const name = await madeName(start({ freeBytes }).create());

    const all = [...older, backupTimeOf(name) ?? 0];
    const deleted = backupsToDelete(all, 'Europe/Moscow');
    expect(await namesInBackups()).toEqual(
      all
        .filter((time) => !deleted.includes(time))
        .map(backupFileName)
        .sort(),
    );
    // The oldest went first, before the backup was made; the pruning deleted the rest after it.
    const forRoom = logged.filter((line) => line.endsWith(' to make room for a new one'));
    expect(forRoom).toEqual([
      `Deleted the old backup ${backupFileName(moscow('2026-12-11', 3))} to make room for a new one`,
    ]);
    expect(logged.indexOf(forRoom[0] ?? '')).toBeLessThan(
      logged.findIndex((line) => line.startsWith('Made the backup ')),
    );
  });

  it('measures the disk again after making room, and makes none when that freed nothing', async () => {
    await mkdir(backupsDir);
    const older = Array.from(
      { length: 20 },
      (_, index) => moscow('2026-12-11', 3) + index * 86_400_000,
    );
    for (const time of older) {
      const name = path.join(backupsDir, backupFileName(time));
      await writeFile(name, 'old');
      await truncate(name, 16 * MiB);
    }

    // As when the old backup is still open elsewhere, or linked: deleting it frees nothing yet.
    const failure = await failureOf(
      start({ freeBytes: () => Promise.resolve(512 * MiB) }).create(),
    );

    expect(failure.reason).toBe('no-space');
    expect(failure.message).toMatch(
      /^There is too little free disk space for a backup: 512 MiB free, /,
    );
    // The oldest was deleted, as the pruning would have once a backup was made.
    expect(await namesInBackups()).toEqual(older.slice(1).map(backupFileName).sort());
  });

  it('never deletes the newest backup to make room, which stays should the new one fail', async () => {
    await mkdir(backupsDir);
    const today = path.join(backupsDir, backupFileName(moscow('2026-12-31', 3, 5)));
    await writeFile(today, 'today’s backup');
    await truncate(today, 16 * MiB);

    const failure = await failureOf(
      start({ freeBytes: () => Promise.resolve(512 * MiB) }).create(),
    );

    expect(failure.reason).toBe('no-space');
    expect(await namesInBackups()).toEqual([path.basename(today)]);
  });

  it('lets a backup under way finish when it stops, and starts none after', async () => {
    const running = start();
    const creating = running.create();

    await running.stop();

    expect(await namesInBackups()).toEqual([await madeName(creating)]);
    expect(await running.create()).toEqual({ kind: 'stopped' });
  });

  it('lists the backups it keeps, the newest first, with their sizes, and gives the file of each', async () => {
    await mkdir(backupsDir);
    const older = backupFileName(moscow('2026-12-30', 3));
    await writeFile(path.join(backupsDir, older), 'an older backup');
    // No backups: a folder named like one, and a file of another name.
    const folder = backupFileName(moscow('2026-12-29', 3));
    await mkdir(path.join(backupsDir, folder));
    await writeFile(path.join(backupsDir, 'notes.txt'), 'notes');
    const running = start();
    const newest = await madeName(running.create());

    const list = await running.list();

    expect(list.map((backup) => backup.name)).toEqual([newest, older]);
    expect(list[0]?.size).toBeGreaterThan(0);
    expect(list[1]).toEqual({ name: older, createdAt: moscow('2026-12-30', 3), size: 15 });
    expect(await running.fileOf(older)).toBe(path.join(backupsDir, older));
    const missing = backupFileName(moscow('2026-12-28', 3));
    // A path that leads back into the folder is no name either.
    const roundabout = [`../${BACKUPS_DIR}/${older}`, `./${older}`, `backups/${older}`];
    for (const name of ['notes.txt', folder, missing, ...roundabout]) {
      expect(await running.fileOf(name)).toBeUndefined();
    }
  });

  it('says how the latest backup fared until one succeeds, and when the schedule tries again', async () => {
    let roomy = false;
    const running = start({
      firstCheckAfterMs: 0,
      checkEveryMs: 5,
      freeBytes: () => Promise.resolve(roomy ? Number.POSITIVE_INFINITY : 0),
    });
    expect(running.status()).toEqual({ lastFailure: null, retryAt: null, lastRestore: null });
    expect(running.schedule).toEqual({ dailyHour: 3, keptDaily: 14, keptWeekly: 8 });

    await eventually(() => expect(running.status().retryAt).not.toBeNull());
    const { lastFailure, retryAt } = running.status();
    expect(lastFailure?.reason).toBe('no-space');
    // An hour after it failed, give or take the second each reading of the test's clock adds.
    expect((retryAt ?? 0) - (lastFailure?.at ?? 0)).toBeGreaterThanOrEqual(3_600_000);
    expect((retryAt ?? 0) - (lastFailure?.at ?? 0)).toBeLessThanOrEqual(3_602_000);

    roomy = true;
    await madeName(running.create());

    expect(running.status()).toEqual({ lastFailure: null, retryAt: null, lastRestore: null });
  });

  describe('asking for a restore', () => {
    const REQUEST = { requestedBy: { userId: 'u1', deviceId: 'd1' }, newDevice: null };

    it('unpacks and checks the backup, then records the request, and makes no more backups', async () => {
      const restart = vi.fn<() => void>();
      const running = start({ restart });
      const name = await madeName(running.create());

      expect(await running.requestRestore(name, REQUEST)).toEqual({ kind: 'requested' });

      const record = JSON.parse(await readFile(path.join(dataDir, RESTORE_FILE), 'utf8')) as {
        requestedAt: number;
        unpacked: string;
      };
      expect(record).toEqual({
        phase: 'requested',
        backup: name,
        requestedAt: record.requestedAt,
        requestedBy: { userId: 'u1', deviceId: 'd1' },
        newDevice: null,
        unpacked: expect.stringMatching(/^\.unpack-/) as unknown,
      });
      expect(record.requestedAt).toBeGreaterThan(NOW);
      expect(await namesInBackups()).toEqual([record.unpacked, name].sort());
      expect(await running.create()).toEqual({ kind: 'stopped' });
      expect(await running.requestRestore(name, REQUEST)).toEqual({ kind: 'pending' });
      // Restarting is for the route to start, once its answer is out.
      expect(restart).not.toHaveBeenCalled();
      running.restart();
      expect(restart).toHaveBeenCalledTimes(1);
    });

    it('refuses a backup it does not keep, or one that fails its check, and asks for nothing', async () => {
      const running = start();
      await mkdir(backupsDir);
      const damaged = 'motoservice-2026-12-30T00-00-00.000Z.tar.gz';
      await writeFile(path.join(backupsDir, damaged), 'not an archive');

      expect(
        await running.requestRestore('motoservice-2026-12-01T00-00-00.000Z.tar.gz', REQUEST),
      ).toEqual({ kind: 'not-found' });
      expect(await running.requestRestore(`../${BACKUPS_DIR}/${damaged}`, REQUEST)).toEqual({
        kind: 'not-found',
      });
      expect(await running.requestRestore(damaged, REQUEST)).toEqual({ kind: 'damaged' });

      expect(logged).toContainEqual(
        expect.stringMatching(/^warn: The backup motoservice-.* can't be restored: /),
      );
      await expect(readFile(path.join(dataDir, RESTORE_FILE))).rejects.toThrow(/ENOENT/);
      expect(await namesInBackups()).toEqual([damaged]);
      expect((await running.create()).kind).toBe('made');
    });

    it('says a restore is under way while the last one is not yet settled', async () => {
      const running = start();
      const name = await madeName(running.create());
      // What a start that carried out a restore leaves until its version is current.
      await writeFile(
        path.join(dataDir, RESTORE_FILE),
        JSON.stringify({
          phase: 'restored',
          backup: name,
          requestedAt: NOW - 2,
          requestedBy: null,
          replaced: 'replaced-2026-12-31T08-14-59.998Z',
          restoredAt: NOW - 1,
        }),
      );

      expect(await running.requestRestore(name, REQUEST)).toEqual({ kind: 'pending' });

      expect((await running.create()).kind).toBe('made');
    });

    it('refuses a backup the disk has no room to unpack', async () => {
      let free = Number.POSITIVE_INFINITY;
      const running = start({ freeBytes: () => Promise.resolve(free) });
      const name = await madeName(running.create());
      free = 1024;

      expect(await running.requestRestore(name, REQUEST)).toEqual({ kind: 'no-space' });

      expect(logged).toContainEqual(
        expect.stringMatching(/^warn: The backup .* too little free disk space to unpack it/),
      );
      expect(await namesInBackups()).toEqual([name]);
    });

    it('refuses a backup made before the setup', async () => {
      db.prepare('UPDATE users SET must_change_password = 1').run();
      const running = start();
      const name = await madeName(running.create());

      expect(await running.requestRestore(name, REQUEST)).toEqual({ kind: 'before-setup' });

      expect(logged).toContainEqual(expect.stringMatching(/made before the setup/));
    });

    it('refuses a backup that would leave the workshop no active owner (decision 5)', async () => {
      const holds = db.prepare(
        "INSERT INTO user_permission_sets (workshop_id, user_id, permission_set_id) VALUES ('w1', ?, 'owner-set')",
      );
      const running = start();
      const name = await madeName(running.create());
      // Since: an owner added after the backup deactivated the one it knows.
      db.prepare(
        "INSERT INTO users (id, workshop_id, login, display_name, password_hash, created_at, updated_at) VALUES ('u2', 'w1', 'second', 'Second Owner', 'not a real hash', ?, ?)",
      ).run(NOW, NOW);
      holds.run('u2');
      db.prepare("UPDATE users SET status = 'deactivated' WHERE id = 'u1'").run();

      const asked = await running.requestRestore(name, {
        requestedBy: { userId: 'u2', deviceId: 'd1' },
        newDevice: null,
      });

      expect(asked).toEqual({ kind: 'leaves-no-owner' });
      expect(logged).toContainEqual(expect.stringMatching(/no active user with the owner preset/));
      await expect(readFile(path.join(dataDir, RESTORE_FILE))).rejects.toThrow(/ENOENT/);
      expect(await namesInBackups()).toEqual([name]);
    });

    /** The database of a server in safe mode: an empty one in memory, as main.ts makes it. */
    function emptyDatabase(): Sqlite {
      const empty = openDatabase(':memory:');
      applyMigrations(empty, planMigrations(empty, MIGRATIONS), NOW);
      return empty;
    }

    const OFFICE = {
      id: 'office',
      kind: 'pc',
      name: 'Office PC',
      credentialHash: 'hash-office',
      lastSeenAt: null,
      createdAt: NOW,
    } as const;

    it('in safe mode, refuses such a backup too, as the damaged database passes on what changed since', async () => {
      const name = await madeName(start().create());
      await backups?.stop();
      // Since: an owner added after the backup deactivated the one it knows; then the database was
      // damaged, though it can still be read, and the server started in safe mode.
      db.prepare(
        "INSERT INTO users (id, workshop_id, login, display_name, password_hash, created_at, updated_at) VALUES ('u2', 'w1', 'second', 'Second Owner', 'not a real hash', ?, ?)",
      ).run(NOW, NOW);
      db.prepare(
        "INSERT INTO user_permission_sets (workshop_id, user_id, permission_set_id) VALUES ('w1', 'u2', 'owner-set')",
      ).run();
      db.prepare("UPDATE users SET status = 'deactivated' WHERE id = 'u1'").run();
      const empty = emptyDatabase();
      try {
        const safe = start({ db: empty, safeMode: true, restart: vi.fn<() => void>() });

        const asked = await safe.requestRestore(name, { requestedBy: null, newDevice: OFFICE });

        expect(asked).toEqual({ kind: 'leaves-no-owner' });
        await safe.stop();
      } finally {
        empty.close();
      }
      await expect(readFile(path.join(dataDir, RESTORE_FILE))).rejects.toThrow(/ENOENT/);
    });

    it("in safe mode, takes such a backup when the damaged database can't be read, as the restore's finish can't read it either", async () => {
      const name = await madeName(start().create());
      await backups?.stop();
      db.prepare("UPDATE users SET status = 'deactivated' WHERE id = 'u1'").run();
      db.close();
      await writeFile(path.join(dataDir, DATABASE_FILE), 'not a database');
      db = emptyDatabase();
      const safe = start({ safeMode: true, restart: vi.fn<() => void>() });

      expect(await safe.requestRestore(name, { requestedBy: null, newDevice: OFFICE })).toEqual({
        kind: 'requested',
      });

      expect(logged).toContainEqual(
        expect.stringMatching(/^warn: The damaged database can't be read/),
      );
    });

    it('restarts by itself shortly should nothing else restart it, and only once', async () => {
      const restart = vi.fn<() => void>();
      const running = start({ restart, restartFallbackMs: 50 });
      const name = await madeName(running.create());

      expect(await running.requestRestore(name, REQUEST)).toEqual({ kind: 'requested' });

      await eventually(() => expect(restart).toHaveBeenCalledTimes(1));
      running.restart();
      expect(restart).toHaveBeenCalledTimes(1);
    });

    it('never restarts by itself once it has stopped', async () => {
      const restart = vi.fn<() => void>();
      const running = start({ restart, restartFallbackMs: 50 });
      const name = await madeName(running.create());
      expect(await running.requestRestore(name, REQUEST)).toEqual({ kind: 'requested' });

      await running.stop();
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(restart).not.toHaveBeenCalled();
    });

    it('makes no backup asked for while the request was checked', async () => {
      const running = start();
      const name = await madeName(running.create());

      const asking = running.requestRestore(name, REQUEST);
      const creating = running.create();

      expect(await asking).toEqual({ kind: 'requested' });
      expect(await creating).toEqual({ kind: 'stopped' });
      expect((await namesInBackups()).filter((entry) => entry.endsWith('.tar.gz'))).toEqual([name]);
    });

    it('asks for nothing once it is stopping', async () => {
      const running = start();
      const name = await madeName(running.create());
      await running.stop();

      expect(await running.requestRestore(name, REQUEST)).toEqual({ kind: 'stopped' });
    });

    it('makes no scheduled backup once a restore is asked for', async () => {
      const first = start();
      const name = await madeName(first.create());
      await first.stop();
      // Days on: the day's backup is due at the first check.
      now = moscow('2027-01-02', 9);
      const running = start({ firstCheckAfterMs: 200, checkEveryMs: 200 });
      logged.length = 0;

      expect(await running.requestRestore(name, REQUEST)).toEqual({ kind: 'requested' });
      await new Promise((resolve) => setTimeout(resolve, 1_000));

      expect((await namesInBackups()).filter((entry) => entry.endsWith('.tar.gz'))).toEqual([name]);
      expect(logged.filter((message) => message.startsWith('Made the backup'))).toEqual([]);
    });

    it('says so when nothing can restart the server', () => {
      start().restart();

      expect(logged).toContain(
        'warn: Nothing restarts this server: start it again, and it restores the backup',
      );
    });

    it('hands on what came of the latest restore', () => {
      const lastRestore = {
        at: NOW - 1,
        backup: 'motoservice-2026-12-30T00-00-00.000Z.tar.gz',
        outcome: 'restored',
        reason: null,
        carryOver: 'carried-over',
      } as const;

      expect(start({ lastRestore }).status().lastRestore).toEqual({
        ...lastRestore,
        backupCreatedAt: Date.UTC(2026, 11, 30),
      });
    });
  });
});
