import Database from 'better-sqlite3';

/** An open SQLite database: the server holds one for its lifetime (architecture §9). */
export type Sqlite = Database.Database;

/** How long a statement waits for another connection's lock, such as a backup's, before it fails. */
const BUSY_TIMEOUT_MS = 5_000;

/**
 * Opens the database in `file`, creating it if it doesn't exist, with the settings every
 * connection uses (architecture §9): WAL, so readers never wait for the writer; `NORMAL` sync,
 * which WAL keeps safe against crashes; foreign keys enforced; DELETE triggers fired for the rows
 * that `INSERT OR REPLACE` deletes; and a busy timeout.
 */
export function openDatabase(file: string): Sqlite {
  const db = new Database(file);
  try {
    const mode = db.pragma('journal_mode = WAL', { simple: true });
    // A database in memory, as in tests, keeps its own journal.
    if (mode !== 'wal' && mode !== 'memory') {
      throw new Error(
        `SQLite can't use WAL for ${file} (journal mode ${String(mode)}): is it on a network share?`,
      );
    }
    db.pragma('synchronous = NORMAL');
    db.pragma('foreign_keys = ON');
    // Without it, the rows that INSERT OR REPLACE deletes fire no DELETE trigger, so a REPLACE
    // would get past the triggers that keep documents as they were: it could reopen a closed work
    // order, or rewrite an audit entry or a reading. Every trigger only raises, so none can recurse.
    db.pragma('recursive_triggers = ON');
    db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * Opens FILE only to read it, changing nothing in it: it keeps its journal mode, and a WAL beside
 * it, which is read as part of it, stays as it is. Close it with `db.close()`, never closeDatabase,
 * which folds the WAL in.
 */
export function openDatabaseToRead(file: string): Sqlite {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * Copies the database into `file` through SQLite's online backup API: a consistent copy, WAL
 * included, while the database stays open. The copy is a plain database file. It overwrites `file`.
 */
export async function backupDatabase(db: Sqlite, file: string): Promise<void> {
  await db.backup(file);
}

/**
 * Closes the database after folding its WAL into the file, so that the file alone holds every
 * committed change and can be copied or replaced. Closing the last connection removes the WAL and
 * shared-memory files. It fails if another connection keeps the checkpoint from completing.
 */
export function closeDatabase(db: Sqlite): void {
  try {
    if (!foldInWal(db)) {
      throw new Error(`Another connection holds ${db.name}, so its WAL can't be folded in`);
    }
  } finally {
    db.close();
  }
}

/**
 * Folds the WAL into the database file, which SQLite syncs as it does. NORMAL sync leaves a commit
 * to the next checkpoint, and until then a power loss can take it back: once folded in, it stays.
 * Says whether it got through: another connection that reads the database can keep it from that.
 */
export function foldInWal(db: Sqlite): boolean {
  const [result] = db.pragma('wal_checkpoint(TRUNCATE)') as CheckpointResult[];
  return result === undefined || result.busy === 0;
}

interface CheckpointResult {
  busy: number;
}

/**
 * What `PRAGMA integrity_check` and `PRAGMA foreign_key_check` find wrong with the database: none
 * when it is sound. The server checks at every start, before it reports ready (architecture §8).
 */
export function integrityProblems(db: Sqlite): string[] {
  const problems = (db.pragma('integrity_check') as IntegrityResult[])
    .map((row) => row.integrity_check)
    .filter((result) => result !== 'ok');
  for (const row of db.pragma('foreign_key_check') as ForeignKeyViolation[]) {
    problems.push(
      `Row ${String(row.rowid)} of ${row.table} refers to a missing row of ${row.parent}`,
    );
  }
  return problems;
}

interface IntegrityResult {
  integrity_check: string;
}

interface ForeignKeyViolation {
  table: string;
  rowid: number | bigint | null;
  parent: string;
}
