import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Sqlite } from './database.ts';
import {
  applyMigrations,
  loadMigrations,
  planMigrations,
  SchemaMismatchError,
} from './migrations.ts';
import { migrationsFolder, temporaryDatabase, temporaryDirectory } from './test-support.ts';
import { transaction } from './transaction.ts';

const CLIENTS = [
  'CREATE TABLE clients (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;',
  '--> statement-breakpoint',
  'CREATE INDEX clients_name ON clients (name);',
].join('\n');
const VEHICLES =
  'CREATE TABLE vehicles (id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES clients (id) ON DELETE CASCADE) STRICT;';
/** How drizzle-kit changes a column SQLite can't alter: a new table, the rows copied, the old one dropped. */
const RECREATE_CLIENTS = [
  'PRAGMA foreign_keys=OFF;',
  '--> statement-breakpoint',
  'CREATE TABLE __new_clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT) STRICT;',
  '--> statement-breakpoint',
  'INSERT INTO __new_clients (id, name) SELECT id, name FROM clients;',
  '--> statement-breakpoint',
  'DROP TABLE clients;',
  '--> statement-breakpoint',
  'ALTER TABLE __new_clients RENAME TO clients;',
  '--> statement-breakpoint',
  'PRAGMA foreign_keys=ON;',
].join('\n');

const NOW = 1_798_632_000_000;

function migrate(db: Sqlite, dir: string): void {
  applyMigrations(db, planMigrations(db, loadMigrations(dir)), NOW);
}

function tables(db: Sqlite): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all() as {
      name: string;
    }[]
  ).map((row) => row.name);
}

describe('loadMigrations', () => {
  it('reads the migrations in the order of the journal, split at the breakpoints, each with its SHA-256', () => {
    const dir = migrationsFolder({ '0000_clients': CLIENTS, '0001_vehicles': VEHICLES });

    const migrations = loadMigrations(dir);

    expect(migrations.map((migration) => migration.tag)).toEqual(['0000_clients', '0001_vehicles']);
    expect(migrations[0]?.statements).toEqual([
      'CREATE TABLE clients (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;',
      'CREATE INDEX clients_name ON clients (name);',
    ]);
    const bytes = readFileSync(path.join(dir, '0000_clients.sql'));
    expect(migrations[0]?.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('refuses a journal whose entries are out of order', () => {
    const dir = migrationsFolder({ '0000_clients': CLIENTS, '0001_vehicles': VEHICLES });
    const journal = path.join(dir, 'meta', '_journal.json');
    const parsed = JSON.parse(readFileSync(journal, 'utf8')) as { entries: unknown[] };
    writeFileSync(journal, JSON.stringify({ ...parsed, entries: parsed.entries.reverse() }));

    expect(() => loadMigrations(dir)).toThrow(/out of order|in place 0/);
  });

  it('refuses a folder without a journal of SQLite migrations', () => {
    const dir = temporaryDirectory();

    expect(() => loadMigrations(dir)).toThrow();
    const other = migrationsFolder({ '0000_clients': CLIENTS });
    writeFileSync(
      path.join(other, 'meta', '_journal.json'),
      JSON.stringify({ dialect: 'postgresql', entries: [] }),
    );
    expect(() => loadMigrations(other)).toThrow(/not a journal of SQLite migrations/);
  });
});

describe('planMigrations and applyMigrations', () => {
  it('applies every migration to a new database, and records each one', () => {
    const db = temporaryDatabase();
    const migrations = loadMigrations(
      migrationsFolder({ '0000_clients': CLIENTS, '0001_vehicles': VEHICLES }),
    );

    const plan = planMigrations(db, migrations);
    expect(plan).toMatchObject({ schemaVersion: 0, targetVersion: 2 });
    applyMigrations(db, plan, NOW);

    expect(tables(db)).toEqual(['clients', 'schema_migrations', 'vehicles']);
    expect(
      db.prepare('SELECT position, tag, sha256, applied_at FROM schema_migrations').all(),
    ).toEqual(
      migrations.map((migration, index) => ({
        position: index + 1,
        tag: migration.tag,
        sha256: migration.sha256,
        applied_at: NOW,
      })),
    );
    expect(planMigrations(db, migrations)).toEqual({
      schemaVersion: 2,
      targetVersion: 2,
      pending: [],
    });
  });

  it('applies only the migrations the database lacks', () => {
    const db = temporaryDatabase();
    migrate(db, migrationsFolder({ '0000_clients': CLIENTS }));
    db.prepare("INSERT INTO clients (id, name) VALUES ('c1', 'Ivanov')").run();

    const plan = planMigrations(
      db,
      loadMigrations(migrationsFolder({ '0000_clients': CLIENTS, '0001_vehicles': VEHICLES })),
    );
    expect(plan.schemaVersion).toBe(1);
    expect(plan.pending.map((migration) => migration.tag)).toEqual(['0001_vehicles']);
    applyMigrations(db, plan, NOW);

    expect(tables(db)).toContain('vehicles');
    expect(db.prepare('SELECT count(*) AS n FROM clients').get()).toEqual({ n: 1 });
  });

  it('refuses a database that a newer server migrated', () => {
    const db = temporaryDatabase();
    migrate(db, migrationsFolder({ '0000_clients': CLIENTS, '0001_vehicles': VEHICLES }));

    const older = loadMigrations(migrationsFolder({ '0000_clients': CLIENTS }));

    expect(() => planMigrations(db, older)).toThrow(SchemaMismatchError);
    expect(() => planMigrations(db, older)).toThrow(/schema version 2, newer than this server's 1/);
  });

  it('refuses a database whose migration differs from the one this server shipped', () => {
    const db = temporaryDatabase();
    migrate(db, migrationsFolder({ '0000_clients': CLIENTS }));

    const edited = loadMigrations(
      migrationsFolder({ '0000_clients': `${CLIENTS}\n-- edited after it shipped` }),
    );

    expect(() => planMigrations(db, edited)).toThrow(SchemaMismatchError);
  });

  it('leaves the database as it was when a migration fails', () => {
    const db = temporaryDatabase();
    migrate(db, migrationsFolder({ '0000_clients': CLIENTS }));
    const broken = migrationsFolder({
      '0000_clients': CLIENTS,
      '0001_vehicles': VEHICLES,
      '0002_broken':
        'CREATE TABLE parts (id TEXT PRIMARY KEY) STRICT;\n--> statement-breakpoint\nSELECT * FROM missing;',
    });

    expect(() => migrate(db, broken)).toThrow(/missing/);

    expect(tables(db)).toEqual(['clients', 'schema_migrations']);
    expect(planMigrations(db, loadMigrations(broken)).schemaVersion).toBe(1);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('recreates a table without its children losing a row, and enforces foreign keys again afterwards', () => {
    const db = temporaryDatabase();
    migrate(db, migrationsFolder({ '0000_clients': CLIENTS, '0001_vehicles': VEHICLES }));
    db.prepare("INSERT INTO clients (id, name) VALUES ('c1', 'Ivanov')").run();
    db.prepare("INSERT INTO vehicles (id, client_id) VALUES ('v1', 'c1')").run();

    migrate(
      db,
      migrationsFolder({
        '0000_clients': CLIENTS,
        '0001_vehicles': VEHICLES,
        '0002_phone': RECREATE_CLIENTS,
      }),
    );

    expect(db.prepare('SELECT id, client_id FROM vehicles').all()).toEqual([
      { id: 'v1', client_id: 'c1' },
    ]);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(() =>
      db.prepare("INSERT INTO vehicles (id, client_id) VALUES ('v2', 'nobody')").run(),
    ).toThrow(/FOREIGN KEY/);
  });

  it('refuses to migrate inside a transaction, where foreign keys stay on', () => {
    const db = temporaryDatabase();
    migrate(db, migrationsFolder({ '0000_clients': CLIENTS, '0001_vehicles': VEHICLES }));
    db.prepare("INSERT INTO clients (id, name) VALUES ('c1', 'Ivanov')").run();
    db.prepare("INSERT INTO vehicles (id, client_id) VALUES ('v1', 'c1')").run();
    const recreating = loadMigrations(
      migrationsFolder({
        '0000_clients': CLIENTS,
        '0001_vehicles': VEHICLES,
        '0002_phone': RECREATE_CLIENTS,
      }),
    );

    expect(() =>
      transaction(db, () => applyMigrations(db, planMigrations(db, recreating), NOW)),
    ).toThrow('Migrations must be applied outside a transaction');

    expect(db.prepare('SELECT count(*) AS n FROM vehicles').get()).toEqual({ n: 1 });
    expect(planMigrations(db, recreating).schemaVersion).toBe(2);
  });

  it('refuses migrations that leave a row referring to a missing one', () => {
    const db = temporaryDatabase();
    migrate(db, migrationsFolder({ '0000_clients': CLIENTS, '0001_vehicles': VEHICLES }));
    db.prepare("INSERT INTO clients (id, name) VALUES ('c1', 'Ivanov')").run();
    db.prepare("INSERT INTO vehicles (id, client_id) VALUES ('v1', 'c1')").run();
    const orphaning = migrationsFolder({
      '0000_clients': CLIENTS,
      '0001_vehicles': VEHICLES,
      '0002_orphan': "DELETE FROM clients WHERE id = 'c1';",
    });

    expect(() => migrate(db, orphaning)).toThrow(/1 rows referring to missing rows/);

    expect(db.prepare('SELECT count(*) AS n FROM clients').get()).toEqual({ n: 1 });
  });
});
