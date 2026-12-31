import {
  applyMigrations,
  loadMigrations,
  MIGRATIONS_DIR,
  openDatabase,
  planMigrations,
  type Sqlite,
} from '@motoservice/db';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATABASE_FILE } from '../database/open.ts';
import { BACKUPS_DIR, BackupError, backupFileName, backupTimeOf } from './manifest.ts';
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

describe('startBackups', () => {
  const MIGRATIONS = loadMigrations(MIGRATIONS_DIR);
  const NOW = moscow('2026-12-31', 9);
  let dataDir: string;
  let backupsDir: string;
  let db: Sqlite;
  let backups: Backups | undefined;
  const logged: string[] = [];

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-schedule-'));
    backupsDir = path.join(dataDir, BACKUPS_DIR);
    db = openDatabase(path.join(dataDir, DATABASE_FILE));
    applyMigrations(db, planMigrations(db, MIGRATIONS), NOW);
    db.prepare(
      'INSERT INTO workshops (id, name, timezone, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('w1', 'Synthetic Workshop', 'Europe/Moscow', 'RUB', NOW, NOW);
    logged.length = 0;
  });

  afterEach(async () => {
    await backups?.stop();
    backups = undefined;
    db.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  function start(options: Partial<BackupsOptions> = {}): Backups {
    let now = NOW;
    backups = startBackups({
      db,
      dataDir,
      appVersion: '0.1.0-test',
      migrations: MIGRATIONS,
      log: {
        info: (message) => logged.push(message),
        warn: (message) => logged.push(`warn: ${message}`),
      },
      // A second apart, as two backups always are.
      clock: () => (now += 1000),
      firstCheckAfterMs: 3_600_000,
      checkEveryMs: 3_600_000,
      ...options,
    });
    return backups;
  }

  const namesInBackups = async () => (await readdir(backupsDir)).sort();

  it('removes what an interrupted backup left, and nothing else', async () => {
    await mkdir(path.join(backupsDir, '.staging-a1b2c3', 'tls'), { recursive: true });
    await mkdir(path.join(backupsDir, '.unpack-d4e5f6'));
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
    await vi.waitFor(() => {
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
    // The check runs before anything queued after it.
    await new Promise((resolve) => setTimeout(resolve, 50));

    await backups?.stop();

    expect(await namesInBackups()).toEqual([today]);
  });

  it('makes one on demand, checks it, and prunes the old ones after it', async () => {
    // A backup every day at 03:00 for the 20 days before.
    await mkdir(backupsDir);
    const older = Array.from(
      { length: 20 },
      (_, index) => moscow('2026-12-11', 3) + index * 86_400_000,
    );
    for (const time of older) await writeFile(path.join(backupsDir, backupFileName(time)), 'old');

    const file = await start().create();

    const all = [...older, backupTimeOf(path.basename(file)) ?? 0];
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

  it('deletes a backup that fails its check, says why, and keeps the old ones', async () => {
    await mkdir(backupsDir);
    const older = Array.from(
      { length: 20 },
      (_, index) => moscow('2026-12-11', 3) + index * 86_400_000,
    );
    for (const time of older) await writeFile(path.join(backupsDir, backupFileName(time)), 'old');
    // A server that knows fewer migrations than its database holds: every backup fails its check.
    const creating = start({ migrations: MIGRATIONS.slice(0, -1) }).create();

    await expect(creating).rejects.toThrow(BackupError);
    await expect(creating).rejects.toThrow(
      /failed its check, and is deleted: .*newer than this server's/,
    );
    expect(await namesInBackups()).toEqual(older.map(backupFileName).sort());
  });

  it('lets a backup under way finish when it stops, and starts none after', async () => {
    const running = start();
    const creating = running.create();

    await running.stop();

    expect(await namesInBackups()).toEqual([path.basename(await creating)]);
    await expect(running.create()).rejects.toThrow(/stopped/);
  });
});
