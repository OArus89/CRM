import { carryOverOf, isSetUp } from '@motoservice/api';
import type {
  BackupOutcome,
  BackupService,
  ReceiveOutcome,
  RestoreRequestOutcome,
} from '@motoservice/api';
import type { Backup, BackupFailureReason } from '@motoservice/contracts';
import type { Migration, Sqlite } from '@motoservice/db';
import { wallClock } from '@motoservice/domain';
import { mkdir, readdir, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { DATABASE_FILE } from '../database/open.ts';
import { createBackup } from './create.ts';
import { BACKED_UP_FOLDERS, BACKUPS_DIR, BackupError, backupTimeOf } from './manifest.ts';
import { adopt, receive, ReceiveRefusal, type Arrived } from './receive.ts';
import {
  carryOverOfDamaged,
  requestRestore,
  RestoreRefusal,
  RestoreUnderWay,
  type RestoreResult,
} from './restore.ts';
import { folderSize, mebibytes } from './tree.ts';
import { verifyBackup } from './verify.ts';

/**
 * How long after a restore is asked for the server restarts by itself, should nothing have called
 * restart: as when the client that asked is gone before the answer, and nothing else would.
 */
const RESTART_FALLBACK_MS = 10_000;

/** The hour, on the workshop's clock, from which each day's backup is due: before it opens. */
export const DAILY_BACKUP_HOUR = 3;

/** The backups that stay (architecture §15): the newest of so many days, and of so many weeks. */
export const KEPT_BACKUPS = { daily: 14, weekly: 8 } as const;

export type Retention = { readonly daily: number; readonly weekly: number };

/**
 * What an interrupted backup, check or upload leaves in backups/: its staging or scratch folder, or
 * the folder a backup arrives in (receive.ts).
 */
const LEFTOVER = /^\.(?:staging|unpack|upload)-/;

/**
 * What a backup must leave free on the disk besides what it takes, at most twice the data, while
 * it is made and checked: room for the database to grow and for an update to download.
 */
const FREE_SPACE_MARGIN = 512 * 1024 * 1024;

/**
 * How long a backup sent to the server may go without a byte arriving: a PC on the LAN sends one
 * without a pause, and one that dies without a word leaves the connection open for good.
 */
const UPLOAD_IDLE_MS = 2 * 60_000;

/** After a scheduled backup fails, the wait before it is tried again: doubled each time, to a day. */
const FIRST_RETRY_MS = 60 * 60 * 1000;
const LAST_RETRY_MS = 24 * 60 * 60 * 1000;

/** How far ahead of the clock a backup may be dated and still count, as a clock set back leaves it. */
const CLOCK_SLACK_MS = 60 * 1000;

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
  /** The bytes free on the disk that holds DIR; what its file system says otherwise. */
  readonly freeBytes?: (dir: string) => Promise<number>;
  readonly firstCheckAfterMs: number;
  readonly checkEveryMs: number;
  /** Stops the server and starts it again, so that it restores a backup asked for as it starts. */
  readonly restart?: () => void;
  /** What came of the latest restore, as the server found it when it started. */
  readonly lastRestore?: RestoreResult | null;
  /** RESTART_FALLBACK_MS otherwise. */
  readonly restartFallbackMs?: number;
  /**
   * Whether the server runs in safe mode (architecture §15): DB is not the workshop's, so no backup
   * is made, by the schedule or on demand; the backups are listed, downloaded and restored.
   */
  readonly safeMode?: boolean;
};

/**
 * The backups, as the API serves them: a backup made on demand gets its name only once it passes
 * its check, one that fails leaves nothing, and the old backups are pruned after one succeeds.
 */
export interface Backups extends BackupService {
  /** Stops the schedule: settles once a backup under way is done. Nothing starts after. */
  stop(): Promise<void>;
}

/**
 * Runs the backups of the data folder (architecture §15): first it removes what an interrupted
 * backup left, then it checks every CHECK_EVERY_MS whether the day's backup is due. Backups, the
 * removal and the pruning run one at a time, and never overlap. After a scheduled backup fails,
 * the next try waits an hour, then twice as long each time, up to a day; any backup that succeeds
 * ends the wait.
 */
export function startBackups(options: BackupsOptions): Backups {
  const clock = options.clock ?? Date.now;
  const backupsDir = path.join(options.dataDir, BACKUPS_DIR);
  const hour = options.dailyHour ?? DAILY_BACKUP_HOUR;
  const keep = options.keep ?? KEPT_BACKUPS;
  const freeBytes = options.freeBytes ?? freeBytesOnDisk;
  let queue: Promise<unknown> = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let retry: { readonly at: number; readonly waitMs: number } | undefined;
  let lastFailure: { readonly at: number; readonly reason: BackupFailureReason } | null = null;
  // Once a restore is asked for, until the server restarts to carry it out: no backup starts.
  let restoring = false;
  let restarted = false;
  let restartFallback: NodeJS.Timeout | undefined;
  const lastRestore = options.lastRestore ?? null;
  const warnedAhead = new Set<string>();

  const exclusively = <T>(job: () => Promise<T>): Promise<T> => {
    const result = queue.then(job);
    queue = result.catch(() => undefined);
    return result;
  };
  const warn = (what: string) => (error: unknown) => {
    options.log.warn(`${what}: ${messageOf(error)}`);
  };

  /** The backups, but any dated ahead of the clock, which must have been set back: left alone. */
  const backupsUpTo = async (now: number): Promise<Map<string, number>> => {
    const backups = await listBackups(backupsDir);
    for (const [name, time] of backups) {
      if (time <= now + CLOCK_SLACK_MS) continue;
      backups.delete(name);
      if (warnedAhead.has(name)) continue;
      warnedAhead.add(name);
      options.log.warn(
        `The backup ${name} is dated ahead of the clock, which must have been set back since: it stays, and no longer counts toward the schedule or the pruning`,
      );
    }
    return backups;
  };

  /** Deletes the backup NAME and says so, or says why it can't: whether it did. */
  const deleteBackup = async (name: string, why = ''): Promise<boolean> => {
    try {
      await rm(path.join(backupsDir, name), { force: true });
    } catch (error) {
      warn(`The old backup ${name} can't be deleted`)(error);
      return false;
    }
    options.log.info(`Deleted the old backup ${name}${why}`);
    return true;
  };

  /**
   * Makes SHORT more bytes free, by the files' sizes, for a backup made at NOW: deletes first what
   * the pruning would delete once it is made, the oldest first, and never the newest backup, which
   * stays should the new one fail. Deletes none when all of them would not free as much. Whether
   * it deleted as much; the disk is measured again after, since a file still open frees nothing.
   */
  const makeRoom = async (now: number, short: number): Promise<boolean> => {
    const backups = await backupsUpTo(now);
    const newest = Math.max(...backups.values());
    const deleting = new Set(
      backupsToDelete([...backups.values(), now], workshopTimeZone(options.db), keep),
    );
    const oldestFirst = [...backups]
      .filter(([, time]) => deleting.has(time) && time !== newest)
      .sort(([, a], [, b]) => a - b);
    const sizes = await Promise.all(
      oldestFirst.map(([name]) => sizeOf(path.join(backupsDir, name))),
    );
    if (sizes.reduce((total, size) => total + size, 0) < short) return false;
    let freed = 0;
    for (const [index, [name]] of oldestFirst.entries()) {
      if (freed >= short) break;
      if (await deleteBackup(name, ' to make room for a new one')) freed += sizes[index] ?? 0;
    }
    return freed >= short;
  };

  /** Deletes what the retention keeps no longer, once a backup made at NOW is there. */
  const prune = async (now: number): Promise<void> => {
    const backups = await backupsUpTo(now);
    const deleting = new Set(
      backupsToDelete([...backups.values()], workshopTimeZone(options.db), keep),
    );
    for (const [name, time] of backups) {
      if (deleting.has(time)) await deleteBackup(name);
    }
  };

  const make = async (): Promise<string> => {
    await mkdir(backupsDir, { recursive: true });
    const now = clock();
    const needed = 2 * (await dataSize(options.dataDir)) + FREE_SPACE_MARGIN;
    let free = await freeBytes(backupsDir);
    if (free < needed && (await makeRoom(now, needed - free))) free = await freeBytes(backupsDir);
    if (free < needed) {
      throw new BackupError(
        `There is too little free disk space for a backup: ${mebibytes(free)} free, ${mebibytes(needed)} needed`,
        { reason: 'no-space' },
      );
    }
    const { file } = await createBackup({
      db: options.db,
      dataDir: options.dataDir,
      appVersion: options.appVersion,
      now,
      check: async (archive) => {
        const check = await verifyBackup(archive, {
          scratchDir: backupsDir,
          migrations: options.migrations,
        });
        if (check.problems.length > 0) {
          throw new BackupError(`The backup failed its check: ${check.problems.join('; ')}`, {
            reason: 'check-failed',
          });
        }
      },
    });
    retry = undefined;
    lastFailure = null;
    options.log.info(`Made the backup ${path.basename(file)}`);
    // Only after a sound one, so that a failing disk never costs the backups that are good. The
    // backup is made either way, so what goes wrong here is only logged.
    await prune(now).catch(warn("The old backups can't be pruned"));
    return file;
  };

  /** As MAKE, and remembers a failure until a backup succeeds. */
  const makeOrRecord = (): Promise<string> =>
    make().catch((error: unknown) => {
      lastFailure = { at: clock(), reason: reasonOf(error) };
      throw error;
    });

  const checkSchedule = async (): Promise<void> => {
    if (stopped || restoring) return;
    const now = clock();
    // A wait that ends further off than it was set for: the clock has been set back since. It
    // ends now, and the next one still doubles.
    if (retry !== undefined && retry.at - now > retry.waitMs) {
      retry = { at: now, waitMs: retry.waitMs };
    }
    if (retry !== undefined && now < retry.at) return;
    // Until the setup is done there is nothing to back up: a backup from before it holds only the
    // owner a new server makes, whose password everyone knows, and no restore takes it.
    if (!isSetUp(options.db)) return;
    const newest = Math.max(...(await backupsUpTo(now)).values());
    const timeZone = workshopTimeZone(options.db);
    if (!dailyBackupDue(now, Number.isFinite(newest) ? newest : undefined, timeZone, hour)) return;
    try {
      await makeOrRecord();
    } catch (error) {
      const waitMs =
        retry === undefined ? FIRST_RETRY_MS : Math.min(2 * retry.waitMs, LAST_RETRY_MS);
      retry = { at: clock() + waitMs, waitMs };
      throw new Error(`${messageOf(error)}; it is tried again in ${waitMs / 3_600_000} h`, {
        cause: error,
      });
    }
  };

  const schedule = (delay: number): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      exclusively(checkSchedule)
        .catch(warn("The day's backup failed"))
        .finally(() => schedule(options.checkEveryMs));
    }, delay);
    timer.unref();
  };

  /** The file of the backup NAME; undefined when the server keeps none so named. */
  const fileOf = async (name: string): Promise<string | undefined> => {
    // Strict, so that no name reaches past the folder.
    if (backupTimeOf(name) === undefined) return undefined;
    const file = path.join(backupsDir, name);
    return (await fileSize(file)) === undefined ? undefined : file;
  };

  /** Restarts the server once, as a requested restore needs; says so when nothing can. */
  function restart(): void {
    clearTimeout(restartFallback);
    if (restarted) return;
    restarted = true;
    if (options.restart === undefined) {
      options.log.warn('Nothing restarts this server: start it again, and it restores the backup');
      return;
    }
    options.restart();
  }

  exclusively(() => removeLeftovers(backupsDir)).catch(
    warn("What an interrupted backup left can't be removed"),
  );
  if (options.safeMode !== true) schedule(options.firstCheckAfterMs);

  return {
    list: async () => {
      const backups: Backup[] = [];
      for (const [name, createdAt] of await listBackups(backupsDir)) {
        // One deleted since, or a folder of that name, is none.
        const size = await fileSize(path.join(backupsDir, name));
        if (size !== undefined) backups.push({ name, createdAt, size });
      }
      return backups.sort((a, b) => b.createdAt - a.createdAt);
    },
    status: () => ({
      lastFailure,
      retryAt: retry?.at ?? null,
      lastRestore:
        lastRestore === null
          ? null
          : { ...lastRestore, backupCreatedAt: backupTimeOf(lastRestore.backup) ?? null },
    }),
    schedule: { dailyHour: hour, keptDaily: keep.daily, keptWeekly: keep.weekly },
    create: async (): Promise<BackupOutcome> => {
      if (stopped || options.safeMode === true) return { kind: 'stopped' };
      try {
        const file = await exclusively(() => {
          // Once a restore is asked for, even behind it in the queue: the server restarts, and makes
          // none. One asked for before the backups stopped still runs.
          if (restoring) throw new StoppedError();
          return makeOrRecord();
        });
        const name = path.basename(file);
        const size = (await fileSize(file)) ?? 0;
        return { kind: 'made', backup: { name, createdAt: backupTimeOf(name) ?? clock(), size } };
      } catch (error) {
        if (error instanceof StoppedError) return { kind: 'stopped' };
        return { kind: 'failed', reason: reasonOf(error), error };
      }
    },
    fileOf,
    requestRestore: async (name, request): Promise<RestoreRequestOutcome> => {
      if (stopped) return { kind: 'stopped' };
      if (restoring) return { kind: 'pending' };
      try {
        return await exclusively(async (): Promise<RestoreRequestOutcome> => {
          if (stopped) return { kind: 'stopped' };
          if (restoring) return { kind: 'pending' };
          const file = await fileOf(name);
          if (file === undefined) return { kind: 'not-found' };
          try {
            await requestRestore(
              options.dataDir,
              {
                backup: name,
                requestedAt: clock(),
                requestedBy: request.requestedBy,
                newDevice: request.newDevice,
              },
              {
                migrations: options.migrations,
                freeBytes,
                margin: FREE_SPACE_MARGIN,
                // What the database the restore would replace passes on, as its finish will
                // read it: in safe mode, the damaged file, which the empty database in memory
                // the server serves stands in for.
                carryOver: () =>
                  options.safeMode === true
                    ? carryOverOfDamaged(options.dataDir, options.log)
                    : carryOverOf(options.db, request.requestedBy?.deviceId ?? null, (error) => {
                        options.log.warn(
                          `The staff's accounts in the workshop's database can't be read, so a backup restored in its place would keep its own: ${error instanceof Error ? error.message : String(error)}`,
                        );
                      }),
              },
            );
          } catch (error) {
            // The last restore stays until the version that carried it out is current.
            if (error instanceof RestoreUnderWay) return { kind: 'pending' };
            if (!(error instanceof RestoreRefusal)) throw error;
            options.log.warn(`The backup ${name} can't be restored: ${error.message}`);
            return { kind: error.reason };
          }
          restoring = true;
          options.log.info(
            `The backup ${name} is to be restored: the server restarts to restore it`,
          );
          restartFallback = setTimeout(restart, options.restartFallbackMs ?? RESTART_FALLBACK_MS);
          return { kind: 'requested' };
        });
      } catch (error) {
        return { kind: 'failed', error };
      }
    },
    receive: async (source, size): Promise<ReceiveOutcome> => {
      if (stopped) return { kind: 'stopped' };
      if (restoring) return { kind: 'pending' };
      let arrived: Arrived | undefined;
      try {
        // Behind the removal of what an interrupted backup left, which could take this one's folder
        // for such.
        await exclusively(() => Promise.resolve());
        arrived = await receive(source, {
          backupsDir,
          size,
          freeBytes,
          margin: FREE_SPACE_MARGIN,
          idleMs: UPLOAD_IDLE_MS,
        });
        const received = arrived;
        return await exclusively(async (): Promise<ReceiveOutcome> => {
          if (stopped) return { kind: 'stopped' };
          // The server restarts to restore another, and would never restore this one.
          if (restoring) return { kind: 'pending' };
          const { name, createdAt } = await adopt(received, {
            backupsDir,
            migrations: options.migrations,
            freeBytes,
            margin: FREE_SPACE_MARGIN,
            log: options.log,
          });
          options.log.info(`The backup ${name} was received`);
          return { kind: 'received', backup: { name, createdAt, size: received.size } };
        });
      } catch (error) {
        if (!(error instanceof ReceiveRefusal)) return { kind: 'failed', error };
        options.log.warn(`A backup sent to the server was not taken in: ${error.message}`);
        return { kind: error.reason };
      } finally {
        if (arrived !== undefined) await rm(arrived.folder, { recursive: true, force: true });
      }
    },
    restart,
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(restartFallback);
      await queue;
    },
  };
}

/** Why ERROR stopped a backup, as the API says it. */
function reasonOf(error: unknown): BackupFailureReason {
  return error instanceof BackupError ? error.reason : 'failed';
}

/** The size of FILE, a regular file; undefined when there is none. */
async function fileSize(file: string): Promise<number | undefined> {
  try {
    const stats = await stat(file);
    return stats.isFile() ? stats.size : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The workshop's time zone, which counts its days; UTC until the setup names it. */
function workshopTimeZone(db: Sqlite): string {
  const row = db.prepare('SELECT timezone FROM workshops ORDER BY created_at LIMIT 1').get() as
    { timezone: string } | undefined;
  return row?.timezone ?? 'UTC';
}

/** What a backup holds before it is compressed: the database with its WAL, and the folders. */
async function dataSize(dataDir: string): Promise<number> {
  let total = 0;
  for (const name of [DATABASE_FILE, `${DATABASE_FILE}-wal`]) {
    total += await stat(path.join(dataDir, name)).then(
      (stats) => stats.size,
      (error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
        throw error;
      },
    );
  }
  for (const folder of BACKED_UP_FOLDERS) total += await folderSize(path.join(dataDir, folder));
  return total;
}

/** The size of FILE: none once it is gone. */
async function sizeOf(file: string): Promise<number> {
  try {
    return (await stat(file)).size;
  } catch {
    return 0;
  }
}

async function freeBytesOnDisk(dir: string): Promise<number> {
  try {
    const { bavail, bsize } = await statfs(dir);
    return bavail * bsize;
  } catch {
    // A file system that can't tell never stops a backup.
    return Number.POSITIVE_INFINITY;
  }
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
    if (LEFTOVER.test(name)) {
      await rm(path.join(backupsDir, name), { recursive: true, force: true });
    }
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

/** A backup asked for once the backups stopped, or a restore was asked for. */
class StoppedError extends Error {
  constructor() {
    super('The backups have stopped');
    this.name = 'StoppedError';
  }
}
