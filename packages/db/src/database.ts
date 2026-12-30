import Database from 'better-sqlite3';

/** An open SQLite database: the server holds one for its lifetime (architecture §9). */
export type Sqlite = Database.Database;

/** How long a statement waits for another connection's lock, such as a backup's, before it fails. */
const BUSY_TIMEOUT_MS = 5_000;

/**
 * Opens the database in `file`, creating it if it doesn't exist, with the settings every
 * connection uses (architecture §9): WAL, so readers never wait for the writer; `NORMAL` sync,
 * which WAL keeps safe against crashes; foreign keys enforced; and a busy timeout.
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
    db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * Copies the database into `file` through SQLite's online backup API: a consistent copy, WAL
 * included, while the database stays open. The copy is a plain database file, which the launcher
 * can put back without knowing SQLite (#20). It overwrites `file`.
 */
export async function backupDatabase(db: Sqlite, file: string): Promise<void> {
  await db.backup(file);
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
