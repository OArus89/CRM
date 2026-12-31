import type { Migration, Sqlite } from '@motoservice/db';
import { wallClock } from '@motoservice/domain';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createBackup } from './create.ts';
import { BACKUPS_DIR, BackupError, backupTimeOf } from './manifest.ts';
import { verifyBackup } from './verify.ts';

/** The hour, on the workshop's clock, from which each day's backup is due: before it opens. */
export const DAILY_BACKUP_HOUR = 3;

/** The backups that stay (architecture §15): the newest of so many days, and of so many weeks. */
export const KEPT_BACKUPS = { daily: 14, weekly: 8 } as const;

export type Retention = { readonly daily: number; readonly weekly: number };

/** What an interrupted backup or check leaves in backups/: its staging or scratch folder. */
const LEFTOVER = /^\.(?:staging|unpack)-/;

/**
 * Whether the day's backup is due at NOW, given when the NEWEST backup was made: it is once the
 * clock in TIME_ZONE has struck HOUR since. A server that was off at that hour makes it once it is
 * back, and one with no backup at all makes one at once.
 */
export function dailyBackupDue(
  now: number,
  newest: number | undefined,
  timeZone: string,
  hour: number,
): boolean {
  if (newest === undefined) return true;
  const today = wallClock(now, timeZone);
  const dueOn = today.hour >= hour ? today.date : dayBefore(today.date);
  const last = wallClock(newest, timeZone);
  return last.date < dueOn || (last.date === dueOn && last.hour < hour);
}

/**
 * Which of the backups made at TIMES to delete, newest first: all but the newest of each of the
 * last KEEP.daily days that have a backup, and the newest of each of the last KEEP.weekly ISO
 * weeks that have one, as the clock in TIME_ZONE counts them. Counting only days and weeks that
 * have a backup, a server that was off for long never loses all its backups at once.
 */
export function backupsToDelete(
  times: readonly number[],
  timeZone: string,
  keep: Retention = KEPT_BACKUPS,
): number[] {
  const newestFirst = [...times].sort((a, b) => b - a);
  const days = new Set<string>();
  const weeks = new Set<string>();
  const kept = new Set<number>();
  for (const time of newestFirst) {
    const { date } = wallClock(time, timeZone);
    if (!days.has(date) && days.size < keep.daily) {
      days.add(date);
      kept.add(time);
    }
    const week = isoWeek(date);
    if (!weeks.has(week) && weeks.size < keep.weekly) {
      weeks.add(week);
      kept.add(time);
    }
  }
  return newestFirst.filter((time) => !kept.has(time));
}

/** The ISO 8601 week of DATE, YYYY-MM-DD, such as 2026-W53: weeks start on Monday. */
export function isoWeek(date: string): string {
  const [year, month, day] = partsOf(date);
  // A week belongs to the year of its Thursday.
  const thursday = new Date(Date.UTC(year, month - 1, day));
  thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7));
  const weekYear = thursday.getUTCFullYear();
  const week = Math.floor((thursday.getTime() - Date.UTC(weekYear, 0, 1)) / 86_400_000 / 7) + 1;
  return `${weekYear}-W${String(week).padStart(2, '0')}`;
}

function dayBefore(date: string): string {
  const [year, month, day] = partsOf(date);
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
}

function partsOf(date: string): [year: number, month: number, day: number] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) throw new Error(`Not a date: ${date}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export type BackupsOptions = {
  readonly db: Sqlite;
  readonly dataDir: string;
  /** This server's version, for each manifest. */
  readonly appVersion: string;
  /** The server's migrations: each new backup is checked against them. */
  readonly migrations: readonly Migration[];
  readonly log: {
    readonly info: (message: string) => void;
    readonly warn: (message: string) => void;
  };
  readonly clock?: () => number;
  /** DAILY_BACKUP_HOUR otherwise. */
  readonly dailyHour?: number;
  /** KEPT_BACKUPS otherwise. */
  readonly keep?: Retention;
  readonly firstCheckAfterMs: number;
  readonly checkEveryMs: number;
};

export interface Backups {
  /**
   * Makes a backup now, once whatever runs is done, and returns its file. It is checked first:
   * one that fails its check is deleted, and the error says why. Then the old ones are pruned.
   */
  create(): Promise<string>;
  /** Stops the schedule: settles once a backup under way is done. Nothing starts after. */
  stop(): Promise<void>;
}

/**
 * Runs the backups of the data folder (architecture §15): first it removes what an interrupted
 * backup left, then it checks every CHECK_EVERY_MS whether the day's backup is due. Backups, the
 * removal and the pruning run one at a time, and never overlap.
 */
export function startBackups(options: BackupsOptions): Backups {
  const clock = options.clock ?? Date.now;
  const backupsDir = path.join(options.dataDir, BACKUPS_DIR);
  const hour = options.dailyHour ?? DAILY_BACKUP_HOUR;
  let queue: Promise<unknown> = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const exclusively = <T>(job: () => Promise<T>): Promise<T> => {
    const result = queue.then(job);
    queue = result.catch(() => undefined);
    return result;
  };
  const warn = (what: string) => (error: unknown) => {
    options.log.warn(`${what}: ${error instanceof Error ? error.message : String(error)}`);
  };

  const make = async (): Promise<string> => {
    const timeZone = workshopTimeZone(options.db);
    const { file } = await createBackup({
      db: options.db,
      dataDir: options.dataDir,
      appVersion: options.appVersion,
      now: clock(),
    });
    const { problems } = await verifyBackup(file, {
      scratchDir: backupsDir,
      migrations: options.migrations,
    });
    if (problems.length > 0) {
      await rm(file, { force: true });
      throw new BackupError(
        `${path.basename(file)} failed its check, and is deleted: ${problems.join('; ')}`,
      );
    }
    options.log.info(`Made the backup ${path.basename(file)}`);
    // Only after a sound one, so that a failing disk never costs the backups that are good.
    const kept = await listBackups(backupsDir);
    const deleting = new Set(backupsToDelete([...kept.values()], timeZone, options.keep));
    for (const [name, time] of kept) {
      if (!deleting.has(time)) continue;
      await rm(path.join(backupsDir, name), { force: true });
      options.log.info(`Deleted the old backup ${name}`);
    }
    return file;
  };

  const schedule = (delay: number): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      exclusively(async () => {
        if (stopped) return;
        const newest = Math.max(...(await listBackups(backupsDir)).values());
        const due = dailyBackupDue(
          clock(),
          Number.isFinite(newest) ? newest : undefined,
          workshopTimeZone(options.db),
          hour,
        );
        if (due) await make();
      })
        .catch(warn("The day's backup failed"))
        .finally(() => schedule(options.checkEveryMs));
    }, delay);
    timer.unref();
  };

  exclusively(() => removeLeftovers(backupsDir)).catch(
    warn("What an interrupted backup left can't be removed"),
  );
  schedule(options.firstCheckAfterMs);

  return {
    create: () =>
      stopped ? Promise.reject(new Error('The backups are stopped')) : exclusively(make),
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      await queue;
    },
  };
}

/** The workshop's time zone, which counts its days; UTC until the setup names it. */
function workshopTimeZone(db: Sqlite): string {
  const row = db.prepare('SELECT timezone FROM workshops ORDER BY created_at LIMIT 1').get() as
    { timezone: string } | undefined;
  return row?.timezone ?? 'UTC';
}

/** The backups in BACKUPS_DIR, by name, with the time each was made. */
async function listBackups(backupsDir: string): Promise<Map<string, number>> {
  const backups = new Map<string, number>();
  for (const name of await namesIn(backupsDir)) {
    const time = backupTimeOf(name);
    if (time !== undefined) backups.set(name, time);
  }
  return backups;
}

async function removeLeftovers(backupsDir: string): Promise<void> {
  for (const name of await namesIn(backupsDir)) {
    if (LEFTOVER.test(name))
      await rm(path.join(backupsDir, name), { recursive: true, force: true });
  }
}

async function namesIn(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
