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
import { syncToDisk } from '../host/index.ts';
import type { LauncherState, PendingRequest } from '../launcher-files.ts';
import { COPIES_DIR, readChanges, writeChanges, type DatabaseChange } from './changes.ts';

export const DATABASE_FILE = 'motoservice.db';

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
 * Opens the database for this server, migrated to its schema and checked. A change is tentative
 * until the launcher makes the version that made it current. Each start first keeps the changes of
 * the current version, then undoes the tentative changes of any other version: whatever version
 * starts next, the previous one in place of a failed update, or a newer one, sees the database as
 * that update found it (architecture §8, step 6). It throws when it can't, and for a database newer
 * than this server, unless install.sh --downgrade asked for this version (step 7).
 */
export async function openServiceDatabase(options: DatabaseOptions): Promise<Sqlite> {
  const { dataDir, migrations, launcher } = options;
  const file = path.join(dataDir, DATABASE_FILE);
  await mkdir(path.join(dataDir, COPIES_DIR), { recursive: true });
  let changes = await readChanges(dataDir);
  if (launcher !== undefined) {
    changes = await keepChangesOf(dataDir, changes, launcher.state.current);
    changes = await undoTentativeChanges(options, changes);
  }

  let db = openDatabase(file);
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
    if (plan.pending.length > 0) changes = await migrate(options, db, plan, changes);
    const problems = integrityProblems(db);
    if (problems.length > 0) {
      throw new Error(
        `The database fails its integrity check, so the server doesn't start: ${problems.join('; ')}`,
      );
    }
    await pruneCopies(dataDir, changes);
    return db;
  } catch (error) {
    if (db.open) db.close();
    throw error;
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
  await putBack(options, first.copy, replaced);
  const undone = { by: options.version, at: now(), replaced };
  const next = changes.map((change) =>
    tentative.includes(change) ? { ...change, undone } : change,
  );
  await writeChanges(options.dataDir, next);
  return next;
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
  closeDatabase(db);
  await putBack(options, source.copy);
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
    // Without the launcher, as in development, nothing is ever undone.
    kept: launcher === undefined || launcher.state.current === version,
  };
  const next = [...changes, change];
  await writeChanges(dataDir, next);
  applyMigrations(db, plan, now());
  options.log(
    `Migrated the database from schema ${plan.schemaVersion} to ${plan.targetVersion}; ${copy} holds it as it was`,
  );
  return next;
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
  await backupDatabase(db, temporary);
  await syncToDisk(temporary);
  await rename(temporary, target);
  await syncToDisk(path.dirname(target));
}

/**
 * Puts the copy NAME back as the database, which must not be open. The copy is checked in a scratch
 * file beside the database first: it must be sound, and hold no migration this server doesn't know.
 * The database it replaces is kept as KEEP, when given. With the database's WAL folded in, the swap
 * is one rename, so a crash leaves one database or the other whole, and the next start puts the copy
 * back again, since the change isn't recorded as undone yet.
 */
async function putBack(options: DatabaseOptions, name: string, keep?: string): Promise<void> {
  const { dataDir, migrations } = options;
  const file = path.join(dataDir, DATABASE_FILE);
  const scratch = `${file}.restore`;
  await removeDatabaseFiles(scratch);
  await copyFile(path.join(dataDir, name), scratch);
  const check = openDatabase(scratch);
  try {
    const problems = integrityProblems(check);
    if (problems.length > 0) throw new Error(`${name} is damaged: ${problems.join('; ')}`);
    planMigrations(check, migrations);
  } catch (error) {
    check.close();
    await removeDatabaseFiles(scratch);
    throw error;
  }
  closeDatabase(check);
  await syncToDisk(scratch);

  if (await exists(file)) {
    const replaced = openDatabase(file);
    try {
      if (keep !== undefined) await makeCopy(replaced, dataDir, keep);
    } catch (error) {
      replaced.close();
      throw error;
    }
    closeDatabase(replaced);
    // A WAL left beside the database would be applied to the copy put in its place.
    const wal = await sizeOf(`${file}-wal`);
    if (wal > 0) throw new Error(`${file} is still open elsewhere, so the copy can't replace it`);
  }
  await rename(scratch, file);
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
 * the remaining changes don't name, leftovers of an interrupted copy included.
 */
async function pruneCopies(dataDir: string, changes: DatabaseChange[]): Promise<void> {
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
    if (!named.has(name)) await rm(path.join(dataDir, name), { force: true });
  }
}
