import { and, eq } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable, SQLiteUpdateSetSource } from 'drizzle-orm/sqlite-core';
import type { Sqlite } from './database.ts';
import { ormOf } from './orm.ts';

/**
 * Another change came first. The API answers CONFLICT, and the client asks the user to reload
 * rather than overwrite someone else's change (architecture §9, Optimistic concurrency).
 */
export class ConflictError extends Error {
  override readonly name = 'ConflictError';
}

/** No such row in the workshop. */
export class NotFoundError extends Error {
  override readonly name = 'NotFoundError';
}

/** A table of mutable business rows: each belongs to a workshop, and has an ID and a version. */
export type VersionedTable = SQLiteTable & {
  readonly workshopId: SQLiteColumn;
  readonly id: SQLiteColumn;
  readonly version: SQLiteColumn;
};

/** The row an update names: its workshop, its ID, and the version the caller read. */
export interface VersionedRow {
  readonly workshopId: string;
  readonly id: string;
  readonly version: number;
}

/**
 * Updates ROW of TABLE if it is still at the version the caller read (architecture §9): sets
 * VALUES and the next version, and returns that version. If another change came first, it throws
 * ConflictError and changes nothing. A row that isn't there, or is another workshop's, is a
 * NotFoundError. Run it in the transaction of the use case, with the audit entry for the change.
 */
export function updateVersioned<T extends VersionedTable>(
  db: Sqlite,
  table: T,
  row: VersionedRow,
  values: SQLiteUpdateSetSource<T>,
): number {
  const orm = ormOf(db);
  const thisRow = and(eq(table.workshopId, row.workshopId), eq(table.id, row.id));
  const next = row.version + 1;
  const { changes } = orm
    .update(table)
    .set({ ...values, version: next })
    .where(and(thisRow, eq(table.version, row.version)))
    .run();
  if (changes === 1) return next;
  if (orm.select({ id: table.id }).from(table).where(thisRow).get() === undefined) {
    throw new NotFoundError(`No row ${row.id} in this workshop`);
  }
  throw new ConflictError(`Row ${row.id} changed since version ${row.version} was read`);
}
