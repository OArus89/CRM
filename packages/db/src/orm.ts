import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { Sqlite } from './database.ts';
import * as schema from './schema.ts';

/** Typed queries over the database, through Drizzle (architecture §4). */
export type Orm = BetterSQLite3Database<typeof schema>;

const orms = new WeakMap<Sqlite, Orm>();

/**
 * Drizzle over the database DB: it uses the same connection, so its queries take part in the
 * transaction open on DB (see `transaction`). One per connection.
 */
export function ormOf(db: Sqlite): Orm {
  let orm = orms.get(db);
  if (orm === undefined) {
    orm = drizzle(db, { schema });
    orms.set(db, orm);
  }
  return orm;
}
