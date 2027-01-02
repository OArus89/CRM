import {
  carryOverOf,
  finishRestore,
  isSetUp,
  leavesAnOwner,
  type CarryOver,
  type CarryOverOutcome,
} from '@motoservice/api';
import { RESTORE_CARRY_OVERS } from '@motoservice/contracts';
import {
  closeDatabase,
  openDatabase,
  openDatabaseToRead,
  type Migration,
  type Sqlite,
} from '@motoservice/db';
import { access, mkdir, readdir, readFile, rename, rm, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { replaceFileDurably, syncToDisk } from '../host/index.ts';
import { CHANGES_FILE, COPIES_DIR } from '../database/changes.ts';
import { DATABASE_FILE, keptAtStart, type DatabaseOptions } from '../database/open.ts';
import { BACKED_UP_FOLDERS, BACKUPS_DIR, BackupError, DATABASE_ENTRY } from './manifest.ts';
import { mebibytes, syncTree } from './tree.ts';
import { checkUnpacked, readManifest, unpackBackup } from './verify.ts';

/**
 * The record of a restore in the data folder, from its request until the server that finished it
 * is current (architecture §15): written before the first file moves, and removed only then, so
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

/** A file in backups/, by its name: never a path, nor a hidden file. */
const backupName = z.string().regex(/^[\w-][\w.-]*$/);

/**
 * A PC that asked in place of a setup, or in safe mode, signed in as admin (POST /setup/restore):
 * the restored data pairs it.
 */
const newDevice = z.object({
  id: z.string().min(1),
  kind: z.enum(['pc', 'phone']),
  name: z.string().min(1),
  credentialHash: z.string().min(1),
  lastSeenAt: z.number().int().nullable(),
  createdAt: z.number().int(),
});

const request = {
  backup: backupName,
  requestedAt: z.number().int(),
  requestedBy: z.object({ userId: z.string().min(1), deviceId: z.string().min(1) }).nullable(),
  // A record from before there was any has none.
  newDevice: newDevice.nullable().default(null),
};

/** The folder in backups/ that holds the backup, unpacked, checked and written to the disk. */
const unpackedName = z.string().regex(/^\.unpack-[\w-]+$/);

/** The folder in backups/ that takes what the restore replaces. */
const replacedName = z.string().regex(/^replaced-[\w.-]+$/);

const stateSchema = z.discriminatedUnion('phase', [
  z.object({ phase: z.literal('requested'), ...request, unpacked: unpackedName }),
  z.object({
    phase: z.literal('moving'),
    ...request,
    unpacked: unpackedName,
    replaced: replacedName,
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
type Requested = Extract<RestoreState, { phase: 'requested' }>;
type Moving = Extract<RestoreState, { phase: 'moving' }>;

/**
 * A restore as it is asked for: the backup, by its name in backups/, when, and by whom: a signed-in
 * user on a paired device, or the owner signed in as admin on a PC of a server that waits for its
 * setup or runs in safe mode, which the restored data pairs (NEW_DEVICE).
 */
export type RestoreRequest = Omit<Requested, 'phase' | 'unpacked'>;

/** A restore whose files are in place, which the restored database is yet to finish. */
export type RestoredState = Extract<RestoreState, { phase: 'restored' }>;

const resultSchema = z.object({
  at: z.number().int(),
  backup: backupName,
  outcome: z.enum(['restored', 'failed']),
  reason: z.enum(['failed']).nullable(),
  // What became of the staff's accounts; a record from before there was any has none.
  carryOver: z.enum(RESTORE_CARRY_OVERS).nullable().default(null),
});

export type RestoreResult = z.output<typeof resultSchema>;

export type RestoreLog = {
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
};

/**
 * Why a backup can't be restored: it fails its check, it was made before the setup, a newer server
 * made it, the disk has too little room to unpack it, or it would leave the workshop no owner.
 */
export class RestoreRefusal extends Error {
  readonly reason: RefusalReason;

  constructor(reason: RefusalReason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RestoreRefusal';
    this.reason = reason;
  }
}

/** A restore asked for while one is already asked for, or not yet settled (finishRestoreAtStart). */
export class RestoreUnderWay extends Error {
  constructor() {
    super('A restore is already asked for');
    this.name = 'RestoreUnderWay';
  }
}

/**
 * Asks for REQUEST's backup to be restored as the server starts next (resumeRestore). The slow
 * part happens here, while the server still serves, so that the start only renames: the launcher
 * gives a start 120 s, whatever the size of the backup. The backup is unpacked into backups/, once
 * its manifest shows the disk has room for it and MARGIN more, as the server goes on writing. It is
 * checked, and so that a restore never wipes the setup, one made before it is refused, as is one
 * that would leave the workshop no active owner once what changed since carries over (decision 5
 * of docs/modules/users.md); then it is written through to the disk before the request names it.
 * A backup that can't be restored throws a RestoreRefusal, and so does a disk that fills; what else
 * goes wrong on the server throws as it is. Either way nothing stays. Throws a RestoreUnderWay
 * when a restore is already asked for, or not yet settled.
 */
export async function requestRestore(
  dataDir: string,
  request: RestoreRequest,
  options: {
    readonly migrations: readonly Migration[];
    /** The bytes free on the disk that holds DIR. */
    readonly freeBytes: (dir: string) => Promise<number>;
    readonly margin: number;
    /**
     * What the database the restore would replace passes on as it is now (carryOverOf): the
     * restore's finish reads it again, so that what changes after the request counts too.
     */
    readonly carryOver: () => CarryOver;
  },
): Promise<void> {
  if ((await readState(dataDir)) !== undefined) throw new RestoreUnderWay();
  const backupsDir = path.join(dataDir, BACKUPS_DIR);
  const archive = path.join(backupsDir, request.backup);
  let unpacked: string;
  try {
    const manifest = await readManifest(archive);
    // A server that can't open its database: an update would.
    if (manifest.schemaVersion > options.migrations.length) {
      throw new RestoreRefusal(
        'too-new',
        `it was made by MotoService ${manifest.appVersion}, whose database is newer than this server's: update the server first`,
      );
    }
    const needed = manifest.files.reduce((sum, file) => sum + file.size, 0) + options.margin;
    const free = await options.freeBytes(backupsDir);
    if (free < needed) {
      throw new RestoreRefusal(
        'no-space',
        `there is too little free disk space to unpack it: ${mebibytes(free)} free, ${mebibytes(needed)} needed`,
      );
    }
    unpacked = await unpackBackup(archive, backupsDir, { manifest });
  } catch (error) {
    throw refusalOf(error);
  }
  try {
    const check = await checkUnpacked(unpacked, options.migrations);
    if (check.problems.length > 0) throw new RestoreRefusal('damaged', check.problems.join('; '));
    if (!madeAfterSetup(path.join(unpacked, DATABASE_ENTRY))) {
      throw new RestoreRefusal(
        'before-setup',
        'it was made before the setup was done, so it holds nothing of the workshop',
      );
    }
    const requesterId = request.requestedBy?.userId ?? null;
    if (!leavesAnOwnerIn(path.join(unpacked, DATABASE_ENTRY), options.carryOver(), requesterId)) {
      throw new RestoreRefusal(
        'leaves-no-owner',
        'it would leave no active user with the owner preset once what changed since it was made carries over: every owner it knows has been deactivated, or has lost the preset, since, or it knows none',
      );
    }
    // Before any of it takes a name the server opens.
    await syncTree(unpacked);
    await syncToDisk(backupsDir);
    await writeState(dataDir, {
      phase: 'requested',
      ...request,
      unpacked: path.basename(unpacked),
    });
  } catch (error) {
    // A record that reached the disk though writing it failed would ask for a restore all the same.
    await rm(path.join(dataDir, RESTORE_FILE), { force: true });
    await rm(unpacked, { recursive: true, force: true });
    throw refusalOf(error);
  }
}

type RefusalReason = 'damaged' | 'before-setup' | 'too-new' | 'no-space' | 'leaves-no-owner';

/** ERROR, as the refusal it makes: a damaged backup, or a full disk; anything else as it is. */
function refusalOf(error: unknown): unknown {
  if (error instanceof RestoreRefusal) return error;
  if (error instanceof BackupError) {
    return new RestoreRefusal('damaged', error.message, { cause: error });
  }
  if ((error as NodeJS.ErrnoException | null)?.code === 'ENOSPC') {
    return new RestoreRefusal('no-space', `the disk is full: ${messageOf(error)}`, {
      cause: error,
    });
  }
  return error;
}

/** What resumeRestore found to do, and what came of it. */
export type ResumedRestore =
  | { readonly kind: 'none' }
  /** The files are in place: the restored database is yet to finish (finishRestoreAtStart). */
  | { readonly kind: 'restored'; readonly state: RestoredState }
  /** It failed, and the data folder is as it was: RESTORE_RESULT_FILE says why. */
  | { readonly kind: 'failed' };

/**
 * Carries a restore through as the server starts, before it opens the database (architecture
 * §15). What a requested one replaces moves to backups/replaced-<time>/, and the backup's files,
 * unpacked as it was asked for, take their places, each move written through before the next.
 * One that a power loss cut short goes on from where it was. Should a move fail, what moved goes
 * back, the request goes, and RESTORE_RESULT_FILE says it failed. Should something fail to go
 * back, this throws, and the record stays for the next start, which tries again: the server must
 * not start on half a restore. A restore whose files are in place is handed on, as long as its
 * record stays.
 */
export async function resumeRestore(options: {
  readonly dataDir: string;
  readonly clock?: () => number;
  readonly log: RestoreLog;
}): Promise<ResumedRestore> {
  const { dataDir, log } = options;
  const clock = options.clock ?? Date.now;
  let state = await readState(dataDir);
  if (state === undefined) return { kind: 'none' };
  if (state.phase === 'requested') {
    try {
      state = await plan(dataDir, state);
    } catch (error) {
      log.warn(
        `The backup ${state.backup} can't be restored, and nothing changed: ${messageOf(error)}`,
      );
      await fail(dataDir, state, clock());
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
      await fail(dataDir, moving, clock());
      return { kind: 'failed' };
    }
    const { backup, requestedAt, requestedBy, newDevice, replaced } = moving;
    state = {
      phase: 'restored',
      backup,
      requestedAt,
      requestedBy,
      newDevice,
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
 * What the database a restore replaced had taken away, its staff's accounts, and the device that
 * asked, as the restored database is to keep them (CarryOver): read at the start that finishes the
 * restore, so that what changed after the request counts too. A database that can't be read, as a
 * damaged one may be, gives nothing, and says so; one whose accounts alone can't be read still
 * gives what it took away.
 */
export async function readCarryOver(
  dataDir: string,
  state: RestoredState,
  log: RestoreLog,
): Promise<CarryOver> {
  const file = replacedDatabaseOf(dataDir, state);
  return (await exists(file)) ? carryOverIn(file, state, log) : nothingFor(state);
}

/** Where the database the restore STATE replaced was set aside. */
function replacedDatabaseOf(dataDir: string, state: RestoredState): string {
  return path.join(dataDir, BACKUPS_DIR, state.replaced, DATABASE_FILE);
}

/** What a database the restore STATE replaced passes on when it passes on nothing. */
function nothingFor(state: RestoredState): CarryOver {
  // A PC that asked in place of a setup, or in safe mode, is new to the restored data: it pairs it.
  return {
    revokedDevices: [],
    deactivatedUsers: [],
    requestingDevice: state.newDevice,
    accounts: null,
  };
}

/** What the database in FILE, which the restore STATE replaced, passes on (readCarryOver). */
function carryOverIn(file: string, state: RestoredState, log: RestoreLog): CarryOver {
  try {
    const carryOver = carryOverInFile(file, state.requestedBy?.deviceId ?? null, (error) => {
      log.warn(
        `The staff's accounts in the database the restore replaced can't be read, so their passwords, logins and permission sets stay as the backup gives them, while devices revoked and users deactivated since it was made stay so: ${messageOf(error)}`,
      );
    });
    return state.newDevice === null
      ? carryOver
      : { ...carryOver, requestingDevice: state.newDevice };
  } catch (error) {
    log.warn(
      `The database the restore replaced can't be read, so devices revoked and users deactivated since the backup was made keep what the backup gives them, and so do the staff's passwords, logins and permission sets: ${messageOf(error)}`,
    );
    return nothingFor(state);
  }
}

/**
 * What the database in FILE passes on (carryOverOf), for the device REQUESTING_DEVICE_ID. It is
 * read only, so that it stays as it is, damaged or not, its WAL with it. Throws when it can't be
 * read at all; should only the staff's accounts fail to read, UNREADABLE_ACCOUNTS hears why.
 */
function carryOverInFile(
  file: string,
  requestingDeviceId: string | null,
  unreadableAccounts: (error: unknown) => void,
): CarryOver {
  const db = openDatabaseToRead(file);
  try {
    return carryOverOf(db, requestingDeviceId, unreadableAccounts);
  } finally {
    db.close();
  }
}

/**
 * What the damaged database of a server in safe mode, in DATA_DIR, would pass on to a backup
 * restored in its place, as the restore's finish reads it once it is set aside (readCarryOver):
 * for the request to check that the restore leaves an owner (requestRestore). One that can't be
 * read passes nothing on, as the finish then finds too.
 */
export function carryOverOfDamaged(dataDir: string, log: RestoreLog): CarryOver {
  const file = path.join(dataDir, DATABASE_FILE);
  try {
    return carryOverInFile(file, null, (error) => {
      log.warn(
        `The staff's accounts in the damaged database can't be read, so a backup restored in its place keeps its own: ${messageOf(error)}`,
      );
    });
  } catch (error) {
    log.warn(
      `The damaged database can't be read, so a backup restored in its place is checked without what it would pass on, as the restore's finish can't read it either: ${messageOf(error)}`,
    );
    return { revokedDevices: [], deactivatedUsers: [], requestingDevice: null, accounts: null };
  }
}

/**
 * Finishes the restore STATE in the restored DATABASE, open and migrated, before the server serves
 * anything (finishRestore), then says that it succeeded. It is forgotten at once if the changes of
 * this VERSION, which LAUNCHER runs, are kept (keptAtStart). If not, they are tentative (ADR 0002):
 * should the version never become current, the next start puts back the database it migrated, and
 * must finish the restore again. So the record stays, and the state comes back, for forgetRestore
 * once the version is current.
 */
export async function finishRestoreAtStart(options: {
  readonly dataDir: string;
  readonly database: Sqlite;
  readonly state: RestoredState;
  readonly version: string;
  readonly launcher: DatabaseOptions['launcher'];
  readonly log: RestoreLog;
}): Promise<RestoredState | undefined> {
  const { dataDir, state, log } = options;
  // Asked before the finish, which waits for no file IO: it reads the database replaced only if
  // it hasn't finished already.
  const replaced = replacedDatabaseOf(dataDir, state);
  const present = await exists(replaced);
  const outcome = finishRestore(options.database, {
    backup: state.backup,
    restoredAt: state.restoredAt,
    requestedBy: state.requestedBy,
    carryOver: () => (present ? carryOverIn(replaced, state, log) : nothingFor(state)),
    carryOverFailed: (error) => {
      log.warn(
        `The staff's accounts couldn't be carried over into the restored database, so their passwords, logins and permission sets stay as the backup ${state.backup} gives them, while devices revoked and users deactivated since it was made stay so: ${messageOf(error)}`,
      );
    },
  });
  if (outcome === 'owners-kept') {
    log.warn(
      `Once what changed since the backup ${state.backup} was made carried over, no active owner was left, so its owners stay active, with the owner preset`,
    );
  }
  await recordRestored(dataDir, state, outcome);
  if (!keptAtStart(options.launcher, options.version)) return state;
  await forgetRestore(dataDir, state, log);
  return undefined;
}

/**
 * Says, once the restored database has finished it (finishRestore), that the restore succeeded,
 * and what became of the staff's accounts: CARRY_OVER.
 */
export async function recordRestored(
  dataDir: string,
  state: RestoredState,
  carryOver: CarryOverOutcome,
): Promise<void> {
  await writeResult(dataDir, {
    at: state.restoredAt,
    backup: state.backup,
    outcome: 'restored',
    reason: null,
    carryOver,
  });
}

/**
 * Forgets a restore, once the server that finished it is current, and deletes the folders of what
 * older restores replaced, but the newest KEPT_REPLACED and its own. Until then the record stays:
 * a version that never becomes current has its changes to the database undone (ADR 0002), and the
 * start that undoes them finishes the restore again.
 */
export async function forgetRestore(
  dataDir: string,
  state: RestoredState,
  log: RestoreLog,
): Promise<void> {
  await removeState(dataDir);
  await pruneReplaced(path.join(dataDir, BACKUPS_DIR), state.replaced, log);
}

/**
 * Concludes, as the server starts, the restore STATE that resumeRestore carried out: finishes it in
 * the restored database (finishRestoreAtStart), or, in SAFE_MODE, which the restored database being
 * damaged starts, gives it up. The DATABASE of safe mode is an empty one in memory: nothing of the
 * restore goes into it.
 */
export async function concludeRestoreAtStart(options: {
  readonly dataDir: string;
  readonly database: Sqlite;
  readonly state: RestoredState;
  readonly version: string;
  readonly launcher: DatabaseOptions['launcher'];
  readonly safeMode: boolean;
  readonly log: RestoreLog;
  readonly now?: () => number;
}): Promise<RestoredState | undefined> {
  if (!options.safeMode) return finishRestoreAtStart(options);
  await abandonRestore(options.dataDir, options.state, (options.now ?? Date.now)());
  options.log.warn(
    `The restore of ${options.state.backup} failed: the database it restored is damaged`,
  );
  return undefined;
}

/**
 * Gives up the restore STATE, whose files are in place, when the server finds the restored database
 * damaged as it starts (safe mode, architecture §15): says that it failed, and forgets it, so that
 * another backup can be restored. What it replaced stays in backups/replaced-<time>/.
 */
async function abandonRestore(dataDir: string, state: RestoredState, now: number): Promise<void> {
  await writeResult(dataDir, {
    at: now,
    backup: state.backup,
    outcome: 'failed',
    reason: 'failed',
    carryOver: null,
  });
  await removeState(dataDir);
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

/** Plans the moves of the restore REQUESTED, whose backup is unpacked and checked already. */
async function plan(dataDir: string, requested: Requested): Promise<Moving> {
  const backupsDir = path.join(dataDir, BACKUPS_DIR);
  const unpacked = path.join(backupsDir, requested.unpacked);
  // Named after the request, so that one cut short before it moved anything uses it again.
  const replaced = `${REPLACED_PREFIX}${new Date(requested.requestedAt).toISOString().replaceAll(':', '-')}`;
  try {
    if (!(await exists(path.join(unpacked, DATABASE_ENTRY)))) {
      throw new Error(`${BACKUPS_DIR}/${requested.unpacked} no longer holds the backup`);
    }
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
      setAside: await existing(SET_ASIDE, (name) => path.join(dataDir, name)),
      bringIn: await existing(BRING_IN, (entry) => path.join(unpacked, entry)),
    };
    await writeState(dataDir, moving);
    return moving;
  } catch (error) {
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
 * Says the restore STATE failed and forgets it, once all is back in place; then removes what it
 * unpacked. Never the other way round: a record of moves whose unpacked backup is gone would read
 * as a restore all but done.
 */
async function fail(dataDir: string, state: Requested | Moving, now: number): Promise<void> {
  await writeResult(dataDir, {
    at: now,
    backup: state.backup,
    outcome: 'failed',
    reason: 'failed',
    carryOver: null,
  });
  await removeState(dataDir);
  const backupsDir = path.join(dataDir, BACKUPS_DIR);
  // What is left otherwise, the next start removes; an empty folder only takes a name.
  await rm(path.join(backupsDir, state.unpacked), { recursive: true, force: true }).catch(
    () => undefined,
  );
  if (state.phase === 'moving') await removeEmpty(path.join(backupsDir, state.replaced));
}

/**
 * Deletes the replaced folders in BACKUPS_DIR but the newest KEPT_REPLACED and OWN, which holds
 * what the restore just finished replaced whatever its name: a clock set back would date it older.
 * Says what it can't delete.
 */
async function pruneReplaced(backupsDir: string, own: string, log: RestoreLog): Promise<void> {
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
    if (name === own) continue;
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

/**
 * Whether the database FILE is of a server whose setup was done. One from before holds nothing of
 * the workshop's, only the owner a new server makes, whose password everyone knows (architecture
 * §6, First run): restored, it would let anyone in.
 */
export function madeAfterSetup(file: string): boolean {
  const db = openDatabase(file);
  try {
    return isSetUp(db);
  } finally {
    closeDatabase(db);
  }
}

/**
 * Whether the database FILE, restored in place of the one whose CARRY_OVER it is, would leave the
 * workshop an active user with the owner preset once what changed since carries over, the user
 * REQUESTER_ID who asks keeping their access (leavesAnOwner).
 */
function leavesAnOwnerIn(file: string, carryOver: CarryOver, requesterId: string | null): boolean {
  const db = openDatabase(file);
  try {
    return leavesAnOwner(db, carryOver, requesterId);
  } finally {
    closeDatabase(db);
  }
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
