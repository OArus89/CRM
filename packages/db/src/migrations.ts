import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Sqlite } from './database.ts';

/**
 * One committed migration, as drizzle-kit wrote it (architecture §9). A migration that shipped in
 * any release is never edited again, so its SHA-256 stays what the databases recorded.
 */
export interface Migration {
  /** drizzle-kit's name for it, such as `0003_storage`, also its file name without `.sql`. */
  readonly tag: string;
  readonly statements: readonly string[];
  /** Of the file's bytes. */
  readonly sha256: string;
}

/** Where a database stands against the migrations a server knows. */
export interface MigrationPlan {
  /** How many migrations the database holds: its schema version. */
  readonly schemaVersion: number;
  /** The schema version once `pending` are applied: how many migrations the server knows. */
  readonly targetVersion: number;
  readonly pending: readonly Migration[];
}

/** The database can't be used with this server: it was migrated by another version. */
export class SchemaMismatchError extends Error {
  override readonly name = 'SchemaMismatchError';
}

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

/** Where the database records the migrations it holds, in order. Created by the first migration run. */
const MIGRATIONS_TABLE = `CREATE TABLE IF NOT EXISTS schema_migrations (
  position INTEGER PRIMARY KEY CHECK (position > 0),
  tag TEXT NOT NULL UNIQUE,
  sha256 TEXT NOT NULL,
  applied_at INTEGER NOT NULL
) STRICT`;

interface JournalEntry {
  idx: number;
  tag: string;
  breakpoints: boolean;
}

/**
 * Reads the migrations drizzle-kit wrote into `dir`: `meta/_journal.json` lists them in order, and
 * each one is `<tag>.sql`, its statements separated by `--> statement-breakpoint`.
 */
export function loadMigrations(dir: string): Migration[] {
  return readJournal(dir).map((entry, index) => {
    if (entry.idx !== index) {
      throw new Error(
        `Migration ${entry.tag} is number ${entry.idx} in the journal, but in place ${index}`,
      );
    }
    const bytes = readFileSync(path.join(dir, `${entry.tag}.sql`));
    const text = bytes.toString('utf8');
    const statements = (entry.breakpoints ? text.split(STATEMENT_BREAKPOINT) : [text])
      .map((statement) => statement.trim())
      .filter((statement) => statement !== '');
    return { tag: entry.tag, statements, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
}

function readJournal(dir: string): JournalEntry[] {
  const file = path.join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(file, 'utf8')) as {
    dialect?: unknown;
    entries?: unknown;
  };
  if (journal.dialect !== 'sqlite' || !Array.isArray(journal.entries)) {
    throw new Error(`${file} is not a journal of SQLite migrations`);
  }
  return journal.entries.map((entry: unknown) => {
    const { idx, tag, breakpoints } = (entry ?? {}) as Partial<JournalEntry>;
    if (typeof idx !== 'number' || typeof tag !== 'string' || !/^[\w-]+$/.test(tag)) {
      throw new Error(`${file} has an entry without a number or a usable tag`);
    }
    return { idx, tag, breakpoints: breakpoints !== false };
  });
}

interface AppliedMigration {
  position: number;
  tag: string;
  sha256: string;
}

/**
 * Compares the migrations the database holds with those the server knows, and returns what is
 * left to apply. The schema guard (architecture §8, step 8): it throws [SchemaMismatchError] for a
 * database with a migration the server doesn't know, which a newer server applied, or with one
 * that differs from the server's, which means a migration was edited after it shipped.
 */
export function planMigrations(db: Sqlite, migrations: readonly Migration[]): MigrationPlan {
  const applied = appliedMigrations(db);
  applied.forEach((row, index) => {
    if (row.position !== index + 1) {
      throw new SchemaMismatchError(
        `The database's migration ${index + 1} is missing: it was changed by hand`,
      );
    }
    const known = migrations[index];
    if (known === undefined) {
      throw new SchemaMismatchError(
        `The database has schema version ${applied.length}, newer than this server's ${migrations.length}: ` +
          'a newer version migrated it. Restore the backup made before that update, or install a newer version.',
      );
    }
    if (known.tag !== row.tag || known.sha256 !== row.sha256) {
      throw new SchemaMismatchError(
        `The database's migration ${row.position} is ${row.tag}, not this server's ${known.tag} as it shipped`,
      );
    }
  });
  return {
    schemaVersion: applied.length,
    targetVersion: migrations.length,
    pending: migrations.slice(applied.length),
  };
}

/** How many migrations the database holds: its schema version. */
export function schemaVersion(db: Sqlite): number {
  return appliedMigrations(db).length;
}

function appliedMigrations(db: Sqlite): AppliedMigration[] {
  const table = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (table === undefined) return [];
  return db
    .prepare('SELECT position, tag, sha256 FROM schema_migrations ORDER BY position')
    .all() as AppliedMigration[];
}

/**
 * Applies the plan's pending migrations, all in one transaction (SQLite's DDL is transactional), so
 * a failure leaves the database as it was. Foreign keys are off meanwhile, as SQLite requires for
 * recreating a table: dropping the old one would otherwise delete or update its children through
 * their `ON DELETE` actions. Before the commit, `foreign_key_check` must find nothing.
 */
export function applyMigrations(db: Sqlite, plan: MigrationPlan, appliedAt: number): void {
  if (plan.pending.length === 0) return;
  // SQLite turns foreign keys off only outside a transaction. Inside one this would do nothing,
  // and dropping a table that a migration recreates would run its children's ON DELETE actions.
  if (db.inTransaction) throw new Error('Migrations must be applied outside a transaction');
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(MIGRATIONS_TABLE);
      const record = db.prepare(
        'INSERT INTO schema_migrations (position, tag, sha256, applied_at) VALUES (?, ?, ?, ?)',
      );
      plan.pending.forEach((migration, index) => {
        for (const statement of migration.statements) db.exec(statement);
        record.run(plan.schemaVersion + index + 1, migration.tag, migration.sha256, appliedAt);
      });
      const violations = db.pragma('foreign_key_check', { simple: false }) as unknown[];
      if (violations.length > 0) {
        throw new Error(`The migrations leave ${violations.length} rows referring to missing rows`);
      }
    }).immediate();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}
