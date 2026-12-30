import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import * as schema from './schema.ts';
import { migratedDatabase } from './test-support.ts';
import { transaction } from './transaction.ts';

const TABLES: readonly SQLiteTable[] = Object.values(schema);

describe('the committed migrations', () => {
  it('make every table STRICT, so that SQLite never stores a value of another type', () => {
    const { db } = migratedDatabase();
    const tables = db
      .prepare(
        "SELECT name, strict FROM pragma_table_list WHERE schema = 'main' AND type = 'table'",
      )
      .all() as { name: string; strict: number }[];

    const loose = tables.filter((table) => !table.name.startsWith('sqlite_') && table.strict !== 1);

    expect(loose).toEqual([]);
    expect(() =>
      db.prepare("UPDATE workshops SET version = 1.5 WHERE name = 'Test workshop'").run(),
    ).toThrow(/cannot store REAL value in INTEGER column/);
  });

  it('create the tables of the schema, column for column', () => {
    const { db } = migratedDatabase();

    for (const table of TABLES) {
      const config = getTableConfig(table);
      const columns = db
        .prepare(`SELECT name, type, "notnull" FROM pragma_table_info(?)`)
        .all(config.name) as { name: string; type: string; notnull: number }[];
      expect(
        columns.map(({ name, type, notnull }) => [name, type.toLowerCase(), notnull === 1]),
        config.name,
      ).toEqual(config.columns.map((column) => [column.name, column.getSQLType(), column.notNull]));
    }
  });

  it('refuse a currency that is not an ISO 4217 code', () => {
    const { db } = migratedDatabase();

    expect(() => db.prepare("UPDATE workshops SET currency = 'rub'").run()).toThrow(
      /CHECK constraint failed: workshops_currency/,
    );
  });

  it('keep audit_log append-only: its entries are never changed or removed', () => {
    const { db, workshopId } = migratedDatabase();
    transaction(db, () => {
      db.prepare(
        "INSERT INTO audit_log (id, workshop_id, at, action, entity_type, entity_id) VALUES ('a1', ?, 1, 'workshop.created', 'workshop', ?)",
      ).run(workshopId, workshopId);
    });

    expect(() => db.prepare("UPDATE audit_log SET action = 'forged'").run()).toThrow(
      'audit_log is append-only: its entries are never changed',
    );
    expect(() => db.prepare('DELETE FROM audit_log').run()).toThrow(
      'audit_log is append-only: its entries are never removed',
    );
    expect(db.prepare('SELECT action FROM audit_log').all()).toEqual([
      { action: 'workshop.created' },
    ]);
  });
});
