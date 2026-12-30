import {
  closeDatabase,
  loadMigrations,
  openDatabase,
  SchemaMismatchError,
  type Migration,
  type Sqlite,
} from '@motoservice/db';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { COPIES_DIR, readChanges, writeChanges } from './changes.ts';
import { DATABASE_FILE, KEPT_CHANGES, openServiceDatabase } from './open.ts';

/** The migrations of the versions below, in order: each version knows the first few. */
const MIGRATIONS: readonly (readonly [tag: string, sql: string])[] = [
  ['0000_clients', 'CREATE TABLE clients (id TEXT PRIMARY KEY) STRICT;'],
  [
    '0001_vehicles',
    'CREATE TABLE vehicles (id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES clients (id)) STRICT;',
  ],
  ['0002_parts', 'CREATE TABLE parts (id TEXT PRIMARY KEY) STRICT;'],
  ...Array.from({ length: 6 }, (_, n): readonly [string, string] => [
    `000${n + 3}_extra`,
    `CREATE TABLE extra${n} (id TEXT PRIMARY KEY) STRICT;`,
  ]),
];

const C = '1.0.0'; // the current version: clients
const Y = '1.1.0'; // an update: vehicles
const Z = '1.1.1'; // a later update without migrations
const W = '1.2.0'; // a newer update: parts
const KNOWN: Record<string, number> = { [C]: 1, [Y]: 2, [Z]: 2, [W]: 3 };

type Launcher = { current: string; pending?: string; downgrade?: boolean };

const directories: string[] = [];
const databases: Sqlite[] = [];
let logs: string[] = [];
let clock = 1_798_632_000_000;

afterEach(() => {
  for (const db of databases.splice(0)) if (db.open) db.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  logs = [];
});

function temporaryDirectory(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'motoservice-database-'));
  directories.push(dir);
  return dir;
}

/** The migrations a version knows, in a folder as drizzle-kit writes it. */
function migrationsOf(version: string): Migration[] {
  const count = KNOWN[version] ?? Number(version.split('.')[2]);
  const dir = temporaryDirectory();
  mkdirSync(path.join(dir, 'meta'));
  const known = MIGRATIONS.slice(0, count);
  const entries = known.map(([tag], idx) => ({
    idx,
    version: '6',
    when: idx,
    tag,
    breakpoints: true,
  }));
  writeFileSync(
    path.join(dir, 'meta', '_journal.json'),
    JSON.stringify({ version: '7', dialect: 'sqlite', entries }),
  );
  for (const [tag, sql] of known) writeFileSync(path.join(dir, `${tag}.sql`), sql);
  return loadMigrations(dir);
}

/** Starts VERSION as the launcher would, with state.json and pending.json saying LAUNCHER. */
async function start(dataDir: string, version: string, launcher?: Launcher): Promise<Sqlite> {
  const db = await openServiceDatabase({
    dataDir,
    version,
    migrations: migrationsOf(version),
    launcher: launcher && {
      state: { current: launcher.current, previous: undefined, failed: [] },
      pending:
        launcher.pending === undefined
          ? undefined
          : { version: launcher.pending, byUpdater: false, downgrade: launcher.downgrade ?? false },
    },
    log: (message) => logs.push(message),
    now: () => (clock += 1_000),
  });
  databases.push(db);
  return db;
}

/** Starts VERSION, lets it work, then stops it. */
async function run(
  dataDir: string,
  version: string,
  launcher: Launcher | undefined,
  work: (db: Sqlite) => void = () => {},
): Promise<void> {
  const db = await start(dataDir, version, launcher);
  work(db);
  closeDatabase(db);
}

function tables(db: Sqlite): string[] {
  const rows = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[];
  return rows.map((row) => row.name);
}

function ids(db: Sqlite, table: 'clients' | 'vehicles'): string[] {
  const rows = db.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as { id: string }[];
  return rows.map((row) => row.id);
}

const addClient = (id: string) => (db: Sqlite) => {
  db.prepare('INSERT INTO clients (id) VALUES (?)').run(id);
};

const addVehicle = (id: string, client: string) => (db: Sqlite) => {
  db.prepare('INSERT INTO vehicles (id, client_id) VALUES (?, ?)').run(id, client);
};

/** As if the start that undid the changes had stopped before it recorded that. */
async function forgetUndoing(dataDir: string): Promise<void> {
  const changes = await readChanges(dataDir);
  await writeChanges(
    dataDir,
    changes.map((change) => ({ ...change, undone: undefined })),
  );
}

describe('openServiceDatabase', () => {
  it('migrates a new database after copying it, and keeps the change of the current version', async () => {
    const dataDir = temporaryDirectory();

    const db = await start(dataDir, C, { current: C });

    expect(tables(db)).toEqual(['clients', 'schema_migrations']);
    const [change, ...others] = await readChanges(dataDir);
    expect(others).toEqual([]);
    expect(change).toMatchObject({
      by: C,
      kind: 'migrate',
      schemaBefore: 0,
      schemaAfter: 1,
      kept: true,
    });
    expect(existsSync(path.join(dataDir, change?.copy ?? ''))).toBe(true);
  });

  it('puts the database back as an update found it, when the update never became current', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    await run(dataDir, Y, { current: C, pending: Y }, addVehicle('v1', 'c1'));

    // The launcher starts the current version in place of the update.
    const db = await start(dataDir, C, { current: C, pending: Y });

    expect(tables(db)).toEqual(['clients', 'schema_migrations']);
    expect(ids(db, 'clients')).toEqual(['c1']);
    const changes = await readChanges(dataDir);
    expect(changes.map(({ by, kept, undone }) => [by, kept, undone?.by])).toEqual([
      [C, true, undefined],
      [Y, false, C],
    ]);
    // The database the update left is kept.
    const replaced = openDatabase(path.join(dataDir, changes[1]?.undone?.replaced ?? ''));
    databases.push(replaced);
    expect(ids(replaced, 'vehicles')).toEqual(['v1']);
    expect(logs).toContain(
      `${Y} changed the database but never became current: putting back ${changes[1]?.copy}, the database as it was before`,
    );
  });

  it('puts it back also once the request for the update is withdrawn', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    await run(dataDir, Y, { current: C, pending: Y });

    // install.sh gave up on the update, withdrew it and started the current version.
    const db = await start(dataDir, C, { current: C });

    expect(tables(db)).toEqual(['clients', 'schema_migrations']);
    expect(ids(db, 'clients')).toEqual(['c1']);
  });

  it('keeps the changes of a version once it is current, through later updates', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    await run(dataDir, Y, { current: C, pending: Y });
    await run(dataDir, Y, { current: Y }, addVehicle('v1', 'c1'));
    await run(dataDir, Z, { current: Y, pending: Z });

    const db = await start(dataDir, Z, { current: Z });

    expect(ids(db, 'vehicles')).toEqual(['v1']);
    expect((await readChanges(dataDir)).map(({ by, kept, undone }) => [by, kept, undone])).toEqual([
      [C, true, undefined],
      [Y, true, undefined],
    ]);
  });

  it('keeps its own changes when the same update is tried again', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    await run(dataDir, Y, { current: C, pending: Y }, addVehicle('v1', 'c1'));

    const db = await start(dataDir, Y, { current: C, pending: Y });

    expect(ids(db, 'vehicles')).toEqual(['v1']);
    expect((await readChanges(dataDir)).some((change) => change.undone !== undefined)).toBe(false);
  });

  it('undoes a failed update before a newer one migrates', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    await run(dataDir, Y, { current: C, pending: Y }, addVehicle('v1', 'c1'));

    const db = await start(dataDir, W, { current: C, pending: W });

    expect(tables(db)).toEqual(['clients', 'parts', 'schema_migrations', 'vehicles']);
    expect(ids(db, 'clients')).toEqual(['c1']);
    expect(ids(db, 'vehicles')).toEqual([]);
  });

  it('puts the copy back again if a start stopped before recording that, and never after', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    await run(dataDir, Y, { current: C, pending: Y });
    await run(dataDir, C, { current: C, pending: Y });
    await forgetUndoing(dataDir);

    await run(dataDir, C, { current: C, pending: Y }, addClient('c2'));
    const db = await start(dataDir, C, { current: C });

    expect(tables(db)).toEqual(['clients', 'schema_migrations']);
    expect(ids(db, 'clients')).toEqual(['c1', 'c2']);
  });

  it('undoes every tentative change, back to the copy made before the first', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    await run(dataDir, Y, { current: C, pending: Y });
    await run(dataDir, C, { current: C, pending: Y });
    await forgetUndoing(dataDir);
    // The update, tried again, migrates the database put back, so it has two tentative changes.
    await run(dataDir, Y, { current: C, pending: Y }, addVehicle('v1', 'c1'));

    await run(dataDir, C, { current: C, pending: Y }, addClient('c2'));
    const db = await start(dataDir, C, { current: C });

    expect(tables(db)).toEqual(['clients', 'schema_migrations']);
    expect(ids(db, 'clients')).toEqual(['c1', 'c2']);
    expect((await readChanges(dataDir)).map(({ by, undone }) => [by, undone?.by])).toEqual([
      [C, undefined],
      [Y, C],
      [Y, C],
    ]);
  });

  it('refuses a database newer than itself, unless install.sh --downgrade asked', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C });
    await run(dataDir, Y, { current: C, pending: Y });
    await run(dataDir, Y, { current: Y }, addClient('c1'));

    await expect(start(dataDir, C, { current: Y, pending: C })).rejects.toThrow(
      SchemaMismatchError,
    );
    await expect(start(dataDir, C, undefined)).rejects.toThrow(SchemaMismatchError);
    const db = await start(dataDir, Y, { current: Y });
    expect(ids(db, 'clients')).toEqual(['c1']);
  });

  it('goes back to the copy made before an update when install.sh --downgrade asks', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    await run(dataDir, Y, { current: C, pending: Y });
    await run(dataDir, Y, { current: Y }, addClient('c2'));

    await run(dataDir, C, { current: Y, pending: C, downgrade: true });
    const db = await start(dataDir, C, { current: C, pending: C, downgrade: true });

    expect(tables(db)).toEqual(['clients', 'schema_migrations']);
    // What was written since the update is lost, as install.sh warned.
    expect(ids(db, 'clients')).toEqual(['c1']);
    const changes = await readChanges(dataDir);
    expect(changes.map(({ by, kind, kept }) => [by, kind, kept])).toEqual([
      [C, 'migrate', true],
      [Y, 'migrate', true],
      [C, 'restore', true],
    ]);
    // The database it replaced is kept.
    const replaced = openDatabase(path.join(dataDir, changes[2]?.copy ?? ''));
    databases.push(replaced);
    expect(ids(replaced, 'clients')).toEqual(['c1', 'c2']);
  });

  it('undoes going back when the older version never becomes current', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    await run(dataDir, Y, { current: C, pending: Y });
    await run(dataDir, Y, { current: Y }, (db) => {
      addClient('c2')(db);
      addVehicle('v1', 'c2')(db);
    });
    await run(dataDir, C, { current: Y, pending: C, downgrade: true });

    // The launcher starts the current version in place of the older one.
    const db = await start(dataDir, Y, { current: Y, pending: C, downgrade: true });

    expect(ids(db, 'clients')).toEqual(['c1', 'c2']);
    expect(ids(db, 'vehicles')).toEqual(['v1']);
  });

  it('refuses to put back a copy holding a migration it does not know, and changes nothing', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    await run(dataDir, Y, { current: C, pending: Y }, addVehicle('v1', 'c1'));
    const [, update] = await readChanges(dataDir);
    copyFileSync(path.join(dataDir, DATABASE_FILE), path.join(dataDir, update?.copy ?? ''));

    await expect(start(dataDir, C, { current: C, pending: Y })).rejects.toThrow(
      SchemaMismatchError,
    );

    const db = await start(dataDir, Y, { current: C, pending: Y });
    expect(ids(db, 'vehicles')).toEqual(['v1']);
    expect(existsSync(path.join(dataDir, `${DATABASE_FILE}.restore`))).toBe(false);
  });

  it('refuses a database that fails its integrity check', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, Y, { current: Y }, (db) => {
      db.pragma('foreign_keys = OFF');
      addVehicle('v1', 'nobody')(db);
    });

    await expect(start(dataDir, Y, { current: Y })).rejects.toThrow(
      "The database fails its integrity check, so the server doesn't start: Row 1 of vehicles refers to a missing row of clients",
    );
  });

  it(`keeps the copies of the last ${KEPT_CHANGES} changes`, async () => {
    const dataDir = temporaryDirectory();
    for (let count = 1; count <= MIGRATIONS.length; count += 1) {
      const version = `2.0.${count}`;
      await run(dataDir, version, { current: version });
    }

    const changes = await readChanges(dataDir);
    expect(changes.map((change) => change.schemaAfter)).toEqual([5, 6, 7, 8, 9]);
    expect(readdirSync(path.join(dataDir, COPIES_DIR)).sort()).toEqual(
      changes.map((change) => path.basename(change.copy)).sort(),
    );
  });

  it('never undoes anything without the launcher, as in development', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, undefined, addClient('c1'));
    await run(dataDir, Y, undefined, addVehicle('v1', 'c1'));

    const db = await start(dataDir, Y, undefined);

    expect(ids(db, 'vehicles')).toEqual(['v1']);
    expect((await readChanges(dataDir)).map((change) => change.kept)).toEqual([true, true]);
  });
});
