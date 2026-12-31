// The server's database at start-up (architecture §8, steps 5 to 8), all before the server reports
// ready: what a version that never became current did to the database is undone, a copy is put back
// when install.sh --downgrade asks, a copy is made before migrating, and the integrity is checked.
import {
  applyMigrations,
  backupDatabase,
  closeDatabase,
  integrityProblems,
  openDatabase,
  planMigrations,
  SchemaMismatchError,
  schemaVersion,
  type Migration,
  type MigrationPlan,
  type Sqlite,
} from '@motoservice/db';
import { randomBytes } from 'node:crypto';
import { access, copyFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { syncToDisk } from '../host/index.ts';
import { readLauncherState, type LauncherState, type PendingRequest } from '../launcher-files.ts';
import { COPIES_DIR, readChanges, writeChanges, type DatabaseChange } from './changes.ts';

export const DATABASE_FILE = 'motoservice.db';
/** Where a copy is checked before it is put back, beside the database. */
const SCRATCH_FILE = `${DATABASE_FILE}.restore`;

/** Changes whose copies stay (architecture §15), besides every change still tentative. */
export const KEPT_CHANGES = 5;

export type DatabaseOptions = {
  readonly dataDir: string;
  /** This server's version. */
  readonly version: string;
  readonly migrations: readonly Migration[];
  /** What the launcher's files say. None in development, which runs without the launcher. */
  readonly launcher?:
    { readonly state: LauncherState; readonly pending?: PendingRequest | undefined } | undefined;
  readonly log: (message: string) => void;
  readonly now?: () => number;
};

/**
 * A database that fails its integrity check, or that SQLite finds damaged, or no database at all,
 * as the server opens it: the current version then starts in safe mode (architecture §15).
 */
export class DatabaseDamagedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DatabaseDamagedError';
  }
}

/**
 * ERROR as a DatabaseDamagedError when it is SQLite's own for a damaged file, WHAT being the file;
 * as it is otherwise.
 */
function damageOf(error: unknown, what = 'the database'): unknown {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== 'string') return error;
  if (code !== 'SQLITE_NOTADB' && !code.startsWith('SQLITE_CORRUPT')) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new DatabaseDamagedError(`SQLite finds ${what} damaged: ${message}`, { cause: error });
}

/** Throws a DatabaseDamagedError when DB fails its integrity check. */
function checkIntact(db: Sqlite): void {
  const problems = integrityProblems(db);
  if (problems.length > 0) {
    throw new DatabaseDamagedError(
      `The database fails its integrity check: ${problems.join('; ')}`,
    );
  }
}

/**
 * Opens the database for this server, migrated to its schema and checked. A change is tentative
 * until the launcher makes the version that made it current. Each start first keeps the changes of
 * the current version, then undoes the tentative changes of any other version: whatever version
 * starts next, the previous one in place of a failed update, or a newer one, sees the database as
 * that update found it (architecture §8, step 6). It throws when it can't, and for a database newer
 * than this server, unless install.sh --downgrade asked for this version (step 7). A database that
 * is damaged throws a DatabaseDamagedError.
 */
export async function openServiceDatabase(options: DatabaseOptions): Promise<Sqlite> {
  const { dataDir, migrations, launcher } = options;
  const file = path.join(dataDir, DATABASE_FILE);
  await mkdir(path.join(dataDir, COPIES_DIR), { recursive: true });
  // What a start that stopped part way left: a scratch file, copies no change names.
  await removeDatabaseFiles(path.join(dataDir, SCRATCH_FILE));
  let changes = await pruneCopies(dataDir, await readChanges(dataDir));
  if (launcher !== undefined) {
    changes = await keepChangesOf(dataDir, changes, launcher.state.current);
    changes = await undoTentativeChanges(options, changes);
  }

  let db: Sqlite;
  try {
    db = openDatabase(file);
  } catch (error) {
    throw damageOf(error);
  }
  try {
    let plan: MigrationPlan;
    try {
      plan = planMigrations(db, migrations);
    } catch (error) {
      if (!(error instanceof SchemaMismatchError) || !downgradeAsked(options)) throw error;
      changes = await goBack(options, db, changes);
      db = openDatabase(file);
      plan = planMigrations(db, migrations);
    }
    // Checked before a migration too, so that a damaged database never gets a change: an update's
    // trial that meets it fails with nothing to undo, and the current version, starting in its
    // place, starts in safe mode (architecture §15).
    checkIntact(db);
    if (plan.pending.length > 0) {
      changes = await migrate(options, db, plan, changes);
      checkIntact(db);
    }
    await pruneCopies(dataDir, changes);
    return db;
  } catch (error) {
    if (db.open) db.close();
    throw damageOf(error);
  }
}

/**
 * Keeps every change up to the last one the current version made: the launcher made that version
 * current only once it was ready, after its changes.
 */
async function keepChangesOf(
  dataDir: string,
  changes: DatabaseChange[],
  current: string,
): Promise<DatabaseChange[]> {
  const last = changes.findLastIndex(
    (change) => change.undone === undefined && change.by === current,
  );
  const keep = (change: DatabaseChange, index: number): boolean =>
    index <= last && !change.kept && change.undone === undefined;
  if (!changes.some(keep)) return changes;
  const next = changes.map((change, index) =>
    keep(change, index) ? { ...change, kept: true } : change,
  );
  await writeChanges(dataDir, next);
  return next;
}

/**
 * Undoes the tentative changes, unless all of them are this version's own, from an earlier try at
 * it: it puts back the copy made before the first of them.
 */
async function undoTentativeChanges(
  options: DatabaseOptions,
  changes: DatabaseChange[],
): Promise<DatabaseChange[]> {
  const tentative = changes.filter((change) => !change.kept && change.undone === undefined);
  const first = tentative[0];
  if (first === undefined || tentative.every((change) => change.by === options.version)) {
    return changes;
  }
  const versions = [...new Set(tentative.map((change) => change.by))].join(', ');
  options.log(
    `${versions} changed the database but never became current: putting back ${first.copy}, the database as it was before`,
  );
  const now = options.now ?? Date.now;
  const replaced = copyName(now(), options.version, 'replaced');
  const scratch = await checkedCopy(options, first.copy);
  await setAside(options, replaced);
  await swapIn(options.dataDir, scratch);
  const undone = { by: options.version, at: now(), replaced };
  const next = changes.map((change) =>
    tentative.includes(change) ? { ...change, undone } : change,
  );
  await writeChanges(options.dataDir, next);
  return next;
}

/**
 * Moves the database out of the way, as KEEP, for a copy to go in its place: through SQLite when
 * it can, which folds the WAL in and finds out whether anything else holds the database. A file
 * SQLite can't read, which the update being undone may have damaged, is moved as it is, its WAL
 * beside it: the copy that replaces it was checked, and the update never got ready, so nothing
 * was written through it.
 */
async function setAside(options: DatabaseOptions, keep: string): Promise<void> {
  const file = path.join(options.dataDir, DATABASE_FILE);
  if (!(await exists(file))) return;
  try {
    await readyToReplace(openDatabase(file), options.dataDir, keep);
  } catch (error) {
    if (!isDamaged(error)) throw error;
    options.log(
      `${file} can't be read (${String(error)}): it is kept as ${keep}, as it is, and the copy goes in its place`,
    );
    const target = path.join(options.dataDir, keep);
    await rename(file, target);
    if (await exists(`${file}-wal`)) await rename(`${file}-wal`, `${target}-wal`);
    await rm(`${file}-shm`, { force: true });
    await syncToDisk(path.dirname(target));
    await syncToDisk(options.dataDir);
  }
}

/** SQLite found the file damaged, or not a database at all. */
function isDamaged(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return (
    typeof code === 'string' && (code === 'SQLITE_NOTADB' || code.startsWith('SQLITE_CORRUPT'))
  );
}

/**
 * Whether VERSION's changes to the database are kept from the start: when the launcher has made it
 * current, or when no launcher runs it, as in development, where nothing is ever undone. Otherwise
 * they stay tentative until it is current, and the next start undoes them if it never was.
 */
export function keptAtStart(launcher: DatabaseOptions['launcher'], version: string): boolean {
  return launcher === undefined || launcher.state.current === version;
}

/**
 * Whether ERROR, which openServiceDatabase threw, starts this VERSION, which LAUNCHER runs, in safe
 * mode (architecture §15): a damaged database, as the current version finds it. A trial of an
 * update fails instead, so that the launcher starts the current version in its place.
 */
export function startsInSafeMode(
  error: unknown,
  launcher: DatabaseOptions['launcher'],
  version: string,
): boolean {
  return error instanceof DatabaseDamagedError && keptAtStart(launcher, version);
}

/** When to look whether the launcher has made this version current, after it reported ready. */
const CURRENT_CHECKS_MS = [500, 1_000, 2_000, 5_000, 10_000, 30_000, 60_000];

/**
 * Keeps this version's changes once the launcher has made it current, which the launcher does as
 * soon as it reports ready (architecture §6). Each start keeps the changes of the current version
 * too, but a version can run for weeks before the next start, and if that start is of a release
 * that ignores the database, such as one from before it, the changes would wait, tentative, for a
 * later version to undo them. Run it once the server has reported ready. Says whether the
 * version became current.
 */
export async function keepChangesOnceCurrent(options: {
  readonly dataDir: string;
  readonly version: string;
  readonly log: (message: string) => void;
  readonly checksMs?: readonly number[];
}): Promise<boolean> {
  const { dataDir, version } = options;
  for (const delay of options.checksMs ?? CURRENT_CHECKS_MS) {
    await sleep(delay, undefined, { ref: false });
    const state = await readLauncherState(dataDir).catch(() => undefined);
    if (state?.current === version) {
      await keepChangesOf(dataDir, await readChanges(dataDir), version);
      return true;
    }
  }
  options.log(
    `The launcher hasn't made ${version} current, so its changes to the database stay tentative`,
  );
  return false;
}

/** install.sh --downgrade asked for this version, which isn't current yet. */
function downgradeAsked({ launcher, version }: DatabaseOptions): boolean {
  return (
    launcher?.pending?.version === version &&
    launcher.pending.downgrade &&
    launcher.state.current !== version
  );
}

/**
 * Going back by hand (architecture §8, step 7): puts back the newest copy this version can open,
 * made at its schema or an older one, and records that as a change of its own, with a copy of the
 * database it replaces. What was written since that copy is lost, as install.sh warned. Closes DB.
 * A copy that can't be put back changes nothing: it is checked before anything is recorded.
 */
async function goBack(
  options: DatabaseOptions,
  db: Sqlite,
  changes: DatabaseChange[],
): Promise<DatabaseChange[]> {
  const { dataDir, version, migrations } = options;
  const source = changes.findLast((change) => change.schemaBefore <= migrations.length);
  if (source === undefined) {
    throw new Error(
      `No copy of the database has a schema ${version} knows, so going back to it needs a backup restored by hand`,
    );
  }
  const scratch = await checkedCopy(options, source.copy);
  options.log(
    `Going back to ${version}, as install.sh --downgrade asked: putting back ${source.copy}, made before ${source.by} changed the database. What was written since is lost`,
  );
  const now = options.now ?? Date.now;
  const copy = copyName(now(), version, 'restore');
  await makeCopy(db, dataDir, copy);
  const change: DatabaseChange = {
    by: version,
    kind: 'restore',
    copy,
    schemaBefore: schemaVersion(db),
    schemaAfter: source.schemaBefore,
    at: now(),
    kept: false,
  };
  const next = [...changes, change];
  await writeChanges(dataDir, next);
  try {
    await readyToReplace(db, dataDir);
  } catch (error) {
    // The database is as it was.
    await forget(options, changes, copy);
    throw error;
  }
  await swapIn(dataDir, scratch);
  return next;
}

/** Makes the copy every migration needs first (architecture §8, step 5), records it, migrates. */
async function migrate(
  options: DatabaseOptions,
  db: Sqlite,
  plan: MigrationPlan,
  changes: DatabaseChange[],
): Promise<DatabaseChange[]> {
  const { dataDir, version, launcher } = options;
  const now = options.now ?? Date.now;
  const copy = copyName(now(), version, 'migrate');
  await makeCopy(db, dataDir, copy);
  const change: DatabaseChange = {
    by: version,
    kind: 'migrate',
    copy,
    schemaBefore: plan.schemaVersion,
    schemaAfter: plan.targetVersion,
    at: now(),
    kept: keptAtStart(launcher, version),
  };
  const next = [...changes, change];
  await writeChanges(dataDir, next);
  try {
    applyMigrations(db, plan, now());
  } catch (error) {
    // The migrations run in one transaction, so the database is as it was.
    await forget(options, changes, copy);
    throw error;
  }
  options.log(
    `Migrated the database from schema ${plan.schemaVersion} to ${plan.targetVersion}; ${copy} holds it as it was`,
  );
  return next;
}

/**
 * Forgets a change that never happened, CHANGES being those before it, and removes its copy, so that
 * a start that keeps failing leaves nothing behind. The copy goes only once the record is gone: a
 * record left, if forgetting fails, names a copy of the database as it still is, which does no harm.
 */
async function forget(
  options: DatabaseOptions,
  changes: DatabaseChange[],
  copy: string,
): Promise<void> {
  try {
    await writeChanges(options.dataDir, changes);
    await rm(path.join(options.dataDir, copy), { force: true });
  } catch (error) {
    options.log(
      `Could not forget a change that never happened, with its copy ${copy}: ${String(error)}`,
    );
  }
}

/** A new copy's name: when, by which version and why, and a random part so that none repeats. */
function copyName(at: number, version: string, reason: string): string {
  const stamp = new Date(at).toISOString().replace(/[-:.]/g, '');
  return `${COPIES_DIR}/${stamp}-${version}-${reason}-${randomBytes(3).toString('hex')}.db`;
}

/** Copies the open database into NAME, through to the disk before NAME exists. */
async function makeCopy(db: Sqlite, dataDir: string, name: string): Promise<void> {
  const target = path.join(dataDir, name);
  const temporary = `${target}.tmp`;
  try {
    await backupDatabase(db, temporary);
    await syncToDisk(temporary);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  await rename(temporary, target);
  await syncToDisk(path.dirname(target));
}

/**
 * Copies NAME into the scratch file beside the database, and checks it there: it must be sound, and
 * hold no migration this server doesn't know. Returns the scratch file, through to the disk. A
 * damaged copy is a DatabaseDamagedError, as the database would be: the database it would replace
 * stays as it is, and the current version starts in safe mode (ADR 0002).
 */
async function checkedCopy(options: DatabaseOptions, name: string): Promise<string> {
  const scratch = path.join(options.dataDir, SCRATCH_FILE);
  await removeDatabaseFiles(scratch);
  await copyFile(path.join(options.dataDir, name), scratch);
  let check: Sqlite | undefined;
  try {
    check = openDatabase(scratch);
    const problems = integrityProblems(check);
    if (problems.length > 0) {
      throw new DatabaseDamagedError(`${name} fails its integrity check: ${problems.join('; ')}`);
    }
    planMigrations(check, options.migrations);
    closeDatabase(check);
  } catch (error) {
    if (check?.open) check.close();
    await removeDatabaseFiles(scratch);
    throw damageOf(error, name);
  }
  await syncToDisk(scratch);
  return scratch;
}

/**
 * Closes DB, the database, to be replaced: keeps a copy of it as KEEP first, when given, and folds
 * its WAL in, since a WAL left beside it would be applied to the copy put in its place.
 */
async function readyToReplace(db: Sqlite, dataDir: string, keep?: string): Promise<void> {
  try {
    if (keep !== undefined) await makeCopy(db, dataDir, keep);
  } catch (error) {
    db.close();
    throw error;
  }
  closeDatabase(db);
  if ((await sizeOf(`${db.name}-wal`)) > 0) {
    throw new Error(`${db.name} is still open elsewhere, so the copy can't replace it`);
  }
}

/**
 * Puts SCRATCH in place of the database in one rename, so that a crash leaves one or the other whole.
 * After a crash before the change is recorded as undone, the next start puts the copy back again.
 */
async function swapIn(dataDir: string, scratch: string): Promise<void> {
  await rename(scratch, path.join(dataDir, DATABASE_FILE));
  await syncToDisk(dataDir);
}

async function removeDatabaseFiles(file: string): Promise<void> {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    await rm(`${file}${suffix}`, { force: true });
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/** The size of FILE, or 0 if there is none. */
async function sizeOf(file: string): Promise<number> {
  try {
    return (await stat(file)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
}

/**
 * Forgets all but the last KEPT_CHANGES changes, keeping every tentative one, and removes the copies
 * the remaining changes don't name, leftovers of an interrupted copy included. Returns the remaining.
 */
async function pruneCopies(dataDir: string, changes: DatabaseChange[]): Promise<DatabaseChange[]> {
  const cut = changes.length - KEPT_CHANGES;
  const remaining = changes.filter(
    (change, index) => index >= cut || (!change.kept && change.undone === undefined),
  );
  if (remaining.length !== changes.length) await writeChanges(dataDir, remaining);
  const named = new Set(
    remaining.flatMap((change) => [change.copy, change.undone?.replaced ?? change.copy]),
  );
  for (const entry of await readdir(path.join(dataDir, COPIES_DIR))) {
    const name = `${COPIES_DIR}/${entry}`;
    // A damaged database set aside keeps its WAL beside it.
    if (named.has(name) || named.has(name.replace(/-wal$/, ''))) continue;
    await rm(path.join(dataDir, name), { force: true });
  }
  return remaining;
}
