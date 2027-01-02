import Database from 'better-sqlite3';
import { getTableName } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';

/**
 * Whether ERROR is SQLite refusing a write that a UNIQUE index or constraint on COLUMNS, of one
 * table and in the index's order, refuses: the backstop of a check that a use case makes first, so
 * that the use case answers a clash the check missed as the check would have, never as a failure
 * of the server. SQLite names the columns of the index in its message, not the index.
 */
export function isUniqueViolation(
  error: unknown,
  columns: readonly [SQLiteColumn, ...SQLiteColumn[]],
): boolean {
  const names = columns.map((column) => `${getTableName(column.table)}.${column.name}`);
  return (
    error instanceof Database.SqliteError &&
    error.code === 'SQLITE_CONSTRAINT_UNIQUE' &&
    error.message === `UNIQUE constraint failed: ${names.join(', ')}`
  );
}
