import type { Migration } from '@motoservice/db';
import { access, mkdir, readdir, readFile, rename, rm, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { replaceFileDurably, syncToDisk } from '../host/index.ts';
import { CHANGES_FILE, COPIES_DIR } from '../database/changes.ts';
import { DATABASE_FILE } from '../database/open.ts';
import { BACKED_UP_FOLDERS, BACKUPS_DIR, BackupError, DATABASE_ENTRY } from './manifest.ts';
import { syncTree } from './tree.ts';
import { checkUnpacked, unpackBackup } from './verify.ts';

/**
 * The record of a restore in the data folder, from its request until the restored database is
 * open (architecture §15): written before the first file moves and removed after the last, so
 * that the next start finishes a restore a power loss cut short, or puts back what it replaced.
 */
export const RESTORE_FILE = 'restore.json';

/** What came of the latest restore, for the backups screen. */
export const RESTORE_RESULT_FILE = 'restore-result.json';

/** How many folders of what restores replaced stay in backups/: the newest. */
export const KEPT_REPLACED = 3;

const REPLACED_PREFIX = 'replaced-';

/**
 * What a restore sets aside, as it is named in the data folder: the database with its WAL, the
 * record of the changes made to it and their copies, and the backed-up folders. The record and the
 * copies belong to the database they set aside: the restored one is where the next start begins.
 */
const SET_ASIDE = [
  DATABASE_FILE,
  `${DATABASE_FILE}-wal`,
  `${DATABASE_FILE}-shm`,
  // Never left in WAL mode, but SQLite would roll it into the restored database.
  `${DATABASE_FILE}-journal`,
  CHANGES_FILE,
  COPIES_DIR,
  ...BACKED_UP_FOLDERS,
] as const;

/** What a restore brings in from the unpacked backup. */
const BRING_IN = [DATABASE_ENTRY, ...BACKED_UP_FOLDERS] as const;

/** The name an entry of the unpacked backup takes in the data folder. */
function placeOf(entry: (typeof BRING_IN)[number]): string {
  return entry === DATABASE_ENTRY ? DATABASE_FILE : entry;
}

const carryOverSchema = z.object({
  revokedDevices: z.array(z.object({ id: z.string().min(1), revokedAt: z.number().int() })),
  deactivatedUsers: z.array(z.string().min(1)),
  requestingDevice: z
    .object({
      id: z.string().min(1),
      kind: z.enum(['pc', 'phone']),
      name: z.string(),
      credentialHash: z.string().min(1),
      lastSeenAt: z.number().int().nullable(),
      createdAt: z.number().int(),
    })
    .nullable(),
});

/** A file in backups/, by its name: never a path, nor a hidden file. */
const backupName = z.string().regex(/^[\w-][\w.-]*$/);

const request = {
  backup: backupName,
  requestedAt: z.number().int(),
  requestedBy: z.object({ userId: z.string().min(1), deviceId: z.string().min(1) }).nullable(),
  carryOver: carryOverSchema,
};

/** The folder in backups/ that takes what the restore replaces. */
const replacedName = z.string().regex(/^replaced-[\w.-]+$/);

const stateSchema = z.discriminatedUnion('phase', [
  z.object({ phase: z.literal('requested'), ...request }),
  z.object({
    phase: z.literal('moving'),
    ...request,
    replaced: replacedName,
    /** The folder in backups/ the backup is unpacked into. */
    unpacked: z.string().regex(/^\.unpack-[\w-]+$/),
    /** What there was to set aside, and to bring in: each moves once. */
    setAside: z.array(z.enum(SET_ASIDE)),
    bringIn: z.array(z.enum(BRING_IN)),
  }),
  z.object({
    phase: z.literal('restored'),
    ...request,
    replaced: replacedName,
    /** When the last file took its place. */
    restoredAt: z.number().int(),
  }),
]);

type RestoreState = z.output<typeof stateSchema>;
type Moving = Extract<RestoreState, { phase: 'moving' }>;

/** A restore as it is asked for: the backup, by its name in backups/, and what it carries over. */
export type RestoreRequest = Omit<Extract<RestoreState, { phase: 'requested' }>, 'phase'>;

/** A restore whose files are in place, which the restored database is yet to finish. */
export type RestoredState = Extract<RestoreState, { phase: 'restored' }>;

const resultSchema = z.object({
  at: z.number().int(),
  backup: backupName,
  outcome: z.enum(['restored', 'failed']),
  reason: z.enum(['check-failed', 'failed']).nullable(),
});

export type RestoreResult = z.output<typeof resultSchema>;

export type RestoreLog = {
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
};

/**
 * Asks for REQUEST's backup to be restored as the server starts next (resumeRestore). Throws when
 * a restore is already asked for or under way.
 */
export async function requestRestore(dataDir: string, request: RestoreRequest): Promise<void> {
  if ((await readState(dataDir)) !== undefined) {
    throw new Error('A restore is already asked for');
  }
  await writeState(dataDir, { phase: 'requested', ...request });
}

/** What resumeRestore found to do, and what came of it. */
export type ResumedRestore =
  | { readonly kind: 'none' }
  /** The files are in place: the restored database is yet to finish (completeRestore). */
  | { readonly kind: 'restored'; readonly state: RestoredState }
  /** It failed, and the data folder is as it was: RESTORE_RESULT_FILE says why. */
  | { readonly kind: 'failed' };

/**
 * Carries a restore through as the server starts, before it opens the database (architecture
 * §15). A requested one is unpacked into backups/, checked and written through to the disk; then
 * what it replaces moves to backups/replaced-<time>/, and the backup's files take their places,
 * each move written through before the next. One that a power loss cut short goes on from where it
 * was. Should the backup fail its check, or a move fail, what moved goes back, the request goes,
 * and RESTORE_RESULT_FILE says it failed. Should something fail to go back, this throws, and the
 * record stays for the next start, which tries again: the server must not start on half a restore.
 */
export async function resumeRestore(options: {
  readonly dataDir: string;
  /** The server's migrations: a backup whose database doesn't suit them is refused. */
  readonly migrations: readonly Migration[];
  readonly clock?: () => number;
  readonly log: RestoreLog;
}): Promise<ResumedRestore> {
  const { dataDir, log } = options;
  const clock = options.clock ?? Date.now;
  let state = await readState(dataDir);
  if (state === undefined) return { kind: 'none' };
  if (state.phase === 'requested') {
    try {
      state = await prepare(dataDir, state, options.migrations);
    } catch (error) {
      log.warn(
        `The backup ${state.backup} can't be restored, and nothing changed: ${messageOf(error)}`,
      );
      await fail(dataDir, state, error instanceof BackupError ? 'check-failed' : 'failed', clock());
      return { kind: 'failed' };
    }
  }
  if (state.phase === 'moving') {
    const moving = state;
    try {
      await moveIn(dataDir, moving);
    } catch (error) {
      log.warn(
        `The restore of ${moving.backup} failed part way, so what it replaced goes back: ${messageOf(error)}`,
      );
      await putBack(dataDir, moving);
      await fail(dataDir, moving, 'failed', clock());
      return { kind: 'failed' };
    }
    const { backup, requestedAt, requestedBy, carryOver, replaced } = moving;
    state = {
      phase: 'restored',
      backup,
      requestedAt,
      requestedBy,
      carryOver,
      replaced,
      restoredAt: clock(),
    };
    await writeState(dataDir, state);
    // Its manifest is all that is left, which the next start removes otherwise.
    await rm(path.join(dataDir, BACKUPS_DIR, moving.unpacked), {
      recursive: true,
      force: true,
    }).catch(() => undefined);
    log.info(`Restored the backup ${backup}; what it replaced is in ${BACKUPS_DIR}/${replaced}`);
  }
  return { kind: 'restored', state };
}

/**
 * Ends a restore once the restored database has finished it (finishRestore in packages/api):
 * says it succeeded, forgets it, and deletes the folders of what older restores replaced, but the
 * newest KEPT_REPLACED.
 */
export async function completeRestore(
  dataDir: string,
  state: RestoredState,
  log: RestoreLog,
): Promise<void> {
  await writeResult(dataDir, {
    at: state.restoredAt,
    backup: state.backup,
    outcome: 'restored',
    reason: null,
  });
  await removeState(dataDir);
  await pruneReplaced(path.join(dataDir, BACKUPS_DIR), log);
}

/** What came of the latest restore; null if none, or if its record can't be read. */
export async function readRestoreResult(dataDir: string): Promise<RestoreResult | null> {
  try {
    const text = await readFile(path.join(dataDir, RESTORE_RESULT_FILE), 'utf8');
    return resultSchema.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

/** Unpacks, checks and writes through the backup REQUESTED names, and plans the moves. */
async function prepare(
  dataDir: string,
  requested: Extract<RestoreState, { phase: 'requested' }>,
  migrations: readonly Migration[],
): Promise<Moving> {
  const backupsDir = path.join(dataDir, BACKUPS_DIR);
  await mkdir(backupsDir, { recursive: true });
  const unpacked = await unpackBackup(path.join(backupsDir, requested.backup), backupsDir);
  // Named after the request, so that one cut short before it moved anything uses it again.
  const replaced = `${REPLACED_PREFIX}${new Date(requested.requestedAt).toISOString().replaceAll(':', '-')}`;
  try {
    const check = await checkUnpacked(unpacked, migrations);
    if (check.problems.length > 0) throw new BackupError(check.problems.join('; '));
    // Before any of it takes a name the server opens.
    await syncTree(unpacked);
    // Whatever were in it would count as set aside already.
    if (!(await holdsNothing(path.join(backupsDir, replaced)))) {
      throw new Error(`${BACKUPS_DIR}/${replaced} holds files already`);
    }
    await mkdir(path.join(backupsDir, replaced, path.dirname(COPIES_DIR)), { recursive: true });
    await syncToDisk(path.join(backupsDir, replaced));
    await syncToDisk(backupsDir);
    const moving: Moving = {
      ...requested,
      phase: 'moving',
      replaced,
      unpacked: path.basename(unpacked),
      setAside: await existing(SET_ASIDE, (name) => path.join(dataDir, name)),
      bringIn: await existing(BRING_IN, (entry) => path.join(unpacked, entry)),
    };
    await writeState(dataDir, moving);
    return moving;
  } catch (error) {
    await rm(unpacked, { recursive: true, force: true });
    await removeEmpty(path.join(backupsDir, replaced));
    throw error;
  }
}

/**
 * Sets aside what MOVING replaces, then brings in the backup's files. All of it is set aside
 * before anything comes in, so that a name in the data folder holds the old file until then, and
 * the backup's after. A move done already is skipped: something set aside is in the replaced
 * folder, and something brought in has left the unpacked one for its place. Anything else, such as
 * a file in the way or one missing from both, throws, and nothing is moved over anything.
 */
async function moveIn(dataDir: string, moving: Moving): Promise<void> {
  const backupsDir = path.join(dataDir, BACKUPS_DIR);
  const replaced = path.join(backupsDir, moving.replaced);
  const unpacked = path.join(backupsDir, moving.unpacked);
  for (const name of moving.setAside) {
    if (await exists(path.join(replaced, name))) continue;
    await moveDurably(path.join(dataDir, name), path.join(replaced, name));
  }
  for (const entry of moving.bringIn) {
    const from = path.join(unpacked, entry);
    const place = path.join(dataDir, placeOf(entry));
    const inPlace = await exists(place);
    if (!(await exists(from))) {
      if (inPlace) continue;
      throw new Error(`${entry} is gone from the unpacked backup`);
    }
    // A rename would replace a file there for good.
    if (inPlace) throw new Error(`${placeOf(entry)} is still in the way`);
    await moveDurably(from, place);
  }
}

/**
 * Undoes what moveIn did of MOVING: the backup's files go back into the unpacked folder, then
 * what was set aside comes back. Throws, naming them, when some can't: the replaced folder then
 * holds what it set aside, and the record of the restore stays, so that the next start finishes it.
 */
async function putBack(dataDir: string, moving: Moving): Promise<void> {
  const backupsDir = path.join(dataDir, BACKUPS_DIR);
  const replaced = path.join(backupsDir, moving.replaced);
  const unpacked = path.join(backupsDir, moving.unpacked);
  const stuck: string[] = [];
  // Nothing comes in until all is set aside: until then, what is in place is the old file.
  const allSetAside = (
    await Promise.all(moving.setAside.map((name) => exists(path.join(replaced, name))))
  ).every(Boolean);
  for (const entry of allSetAside ? [...moving.bringIn].reverse() : []) {
    const from = path.join(unpacked, entry);
    const place = path.join(dataDir, placeOf(entry));
    if ((await exists(from)) || !(await exists(place))) continue;
    await moveDurably(place, from).catch(() => {
      stuck.push(placeOf(entry));
    });
  }
  for (const name of [...moving.setAside].reverse()) {
    if (!(await exists(path.join(replaced, name)))) continue;
    // What the backup brought in under that name, which couldn't go back, stays in its way.
    if (await exists(path.join(dataDir, name))) {
      stuck.push(name);
      continue;
    }
    await moveDurably(path.join(replaced, name), path.join(dataDir, name)).catch(() => {
      stuck.push(name);
    });
  }
  if (stuck.length > 0) {
    throw new Error(
      `The restore of ${moving.backup} failed part way, and ${[...new Set(stuck)].join(', ')} couldn't be put right: ${BACKUPS_DIR}/${moving.replaced} holds what it set aside, and the next start finishes the restore`,
    );
  }
}

/**
 * Says the restore STATE failed for REASON and forgets it, once all is back in place; then removes
 * what it unpacked. Never the other way round: a record of moves whose unpacked backup is gone
 * would read as a restore all but done.
 */
async function fail(
  dataDir: string,
  state: RestoreState,
  reason: 'check-failed' | 'failed',
  now: number,
): Promise<void> {
  await writeResult(dataDir, { at: now, backup: state.backup, outcome: 'failed', reason });
  await removeState(dataDir);
  if (state.phase === 'moving') {
    const backupsDir = path.join(dataDir, BACKUPS_DIR);
    // What is left otherwise, the next start removes; an empty folder only takes a name.
    await rm(path.join(backupsDir, state.unpacked), { recursive: true, force: true }).catch(
      () => undefined,
    );
    await removeEmpty(path.join(backupsDir, state.replaced));
  }
}

/** Deletes the replaced folders in BACKUPS_DIR but the newest KEPT_REPLACED; says what it can't. */
async function pruneReplaced(backupsDir: string, log: RestoreLog): Promise<void> {
  const folders: string[] = [];
  for (const name of await readdir(backupsDir)) {
    if (!name.startsWith(REPLACED_PREFIX)) continue;
    const isFolder = await stat(path.join(backupsDir, name)).then(
      (stats) => stats.isDirectory(),
      () => false,
    );
    if (isFolder) folders.push(name);
  }
  // Named by the time of their request, which sorts as the names do.
  for (const name of folders.sort().reverse().slice(KEPT_REPLACED)) {
    try {
      await rm(path.join(backupsDir, name), { recursive: true, force: true });
      log.info(`Deleted ${BACKUPS_DIR}/${name}, what an older restore replaced`);
    } catch (error) {
      log.warn(`${BACKUPS_DIR}/${name} can't be deleted: ${messageOf(error)}`);
    }
  }
}

/** Moves FROM to TO, and writes the move through to the disk before it returns. */
async function moveDurably(from: string, to: string): Promise<void> {
  await rename(from, to);
  await syncToDisk(path.dirname(to));
  if (path.dirname(from) !== path.dirname(to)) await syncToDisk(path.dirname(from));
}

/** The NAMES whose place PLACE_OF gives exists. */
async function existing<T extends string>(
  names: readonly T[],
  placeOf: (name: T) => string,
): Promise<T[]> {
  const found: T[] = [];
  for (const name of names) if (await exists(placeOf(name))) found.push(name);
  return found;
}

/** Whether the folder DIR is missing, or holds no more than an empty folder for the copies. */
async function holdsNothing(dir: string): Promise<boolean> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  }
  const copiesParent = path.dirname(COPIES_DIR);
  if (names.some((name) => name !== copiesParent)) return false;
  return names.length === 0 || (await readdir(path.join(dir, copiesParent))).length === 0;
}

/** Removes the folder DIR if it holds nothing but empty folders. */
async function removeEmpty(dir: string): Promise<void> {
  await rmdir(path.join(dir, path.dirname(COPIES_DIR))).catch(() => undefined);
  await rmdir(dir).catch(() => undefined);
}

async function readState(dataDir: string): Promise<RestoreState | undefined> {
  let text: string;
  try {
    text = await readFile(path.join(dataDir, RESTORE_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  try {
    return stateSchema.parse(JSON.parse(text));
  } catch (error) {
    // Written whole or not at all, so only a damaged disk or a hand gets here: what the data
    // folder holds is then unknown, and the server must not start on it.
    throw new Error(
      `${RESTORE_FILE} in the data folder can't be read, so a restore may be cut short: ${messageOf(error)}`,
      { cause: error },
    );
  }
}

function writeState(dataDir: string, state: RestoreState): Promise<void> {
  return replaceFileDurably(
    path.join(dataDir, RESTORE_FILE),
    `${JSON.stringify(state, null, 2)}\n`,
    0o600,
  );
}

async function removeState(dataDir: string): Promise<void> {
  await rm(path.join(dataDir, RESTORE_FILE), { force: true });
  await syncToDisk(dataDir);
}

function writeResult(dataDir: string, result: RestoreResult): Promise<void> {
  return replaceFileDurably(
    path.join(dataDir, RESTORE_RESULT_FILE),
    `${JSON.stringify(result, null, 2)}\n`,
  );
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
