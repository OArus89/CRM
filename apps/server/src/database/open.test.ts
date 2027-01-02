import { carryOverOf, finishRestore } from '@motoservice/api';
import { addDevice, addUser, addWorkshop, openSession, TEST_NOW } from '@motoservice/api/testing';
import {
  closeDatabase,
  loadMigrations,
  MIGRATIONS_DIR,
  openDatabase,
  openDatabaseToRead,
  SchemaMismatchError,
  type Migration,
  type Sqlite,
} from '@motoservice/db';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { STATE_FILE } from '../launcher-files.ts';
import { CHANGES_FILE, COPIES_DIR, readChanges, writeChanges } from './changes.ts';
import { finishGoingBackAtStart } from './going-back.ts';
import {
  DATABASE_FILE,
  DatabaseDamagedError,
  keepChangesOnceCurrent,
  KEPT_CHANGES,
  openServiceDatabase,
  startsInSafeMode,
} from './open.ts';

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

/** What no test expects to fail: it fails the test. */
function unexpected(error: unknown): never {
  throw error;
}

function temporaryDirectory(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'motoservice-database-'));
  directories.push(dir);
  return dir;
}

/** The migrations a version knows. */
function migrationsOf(version: string): Migration[] {
  return migrationFolder(MIGRATIONS.slice(0, KNOWN[version] ?? Number(version.split('.')[2])));
}

/** KNOWN (tag, SQL), in a folder as drizzle-kit writes it. */
function migrationFolder(known: readonly (readonly [tag: string, sql: string])[]): Migration[] {
  const dir = temporaryDirectory();
  mkdirSync(path.join(dir, 'meta'));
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
async function start(
  dataDir: string,
  version: string,
  launcher?: Launcher,
  migrations = migrationsOf(version),
): Promise<Sqlite> {
  const db = await openServiceDatabase({
    dataDir,
    version,
    migrations,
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

/** Enough clients for them to fill pages of their own. */
const addClients = (db: Sqlite) => {
  const insert = db.prepare('INSERT INTO clients (id) VALUES (?)');
  db.transaction(() => {
    for (let n = 0; n < 3_000; n += 1) {
      insert.run(`client-${String(n).padStart(6, '0')}-${'x'.repeat(40)}`);
    }
  })();
};

/**
 * Damages the database in DATA_DIR as a failing disk might: its last page, which holds clients,
 * no longer reads as part of a b-tree. What leaves clients alone, such as a migration, doesn't
 * notice; the integrity check does.
 */
function damageLastPage(dataDir: string): void {
  const file = path.join(dataDir, DATABASE_FILE);
  const db = openDatabase(file);
  const pageSize = db.pragma('page_size', { simple: true }) as number;
  closeDatabase(db);
  const fd = openSync(file, 'r+');
  try {
    writeSync(fd, Buffer.alloc(4, 0xff), 0, 4, statSync(file).size - pageSize);
  } finally {
    closeSync(fd);
  }
}

/** As if the start that undid the changes had stopped before it recorded that. */
async function forgetUndoing(dataDir: string): Promise<void> {
  const changes = await readChanges(dataDir);
  await writeChanges(
    dataDir,
    changes.map((change) => ({ ...change, undone: undefined })),
  );
}

// Each test copies and migrates real databases, several times over: a slow Windows runner takes
// more than the default five seconds for some (#90).
describe('openServiceDatabase', { timeout: 30_000 }, () => {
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

  it('puts the copy back over a database the update left damaged, and keeps that as it is', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    await run(dataDir, Y, { current: C, pending: Y });
    writeFileSync(path.join(dataDir, DATABASE_FILE), 'not a database');

    const db = await start(dataDir, C, { current: C, pending: Y });

    expect(tables(db)).toEqual(['clients', 'schema_migrations']);
    expect(ids(db, 'clients')).toEqual(['c1']);
    const [, update] = await readChanges(dataDir);
    const replaced = path.join(dataDir, update?.undone?.replaced ?? '');
    expect(readFileSync(replaced, 'utf8')).toBe('not a database');
    expect(logs).toContainEqual(expect.stringContaining("can't be read"));
  });

  it('keeps the changes of a version as soon as the launcher makes it current', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    // An update gets ready, becomes current, and serves for weeks without a restart.
    await run(dataDir, Y, { current: C, pending: Y }, (db) => {
      writeFileSync(path.join(dataDir, STATE_FILE), JSON.stringify({ current: Y, previous: C }));
      addVehicle('v1', 'c1')(db);
    });
    await keepChangesOnceCurrent({ dataDir, version: Y, log: (m) => logs.push(m), checksMs: [0] });
    // Then the owner goes back to a release from before the database, which ignores it, and
    // later installs a newer version.
    const db = await start(dataDir, W, { current: '0.1.0-canary.11', pending: W });

    expect(ids(db, 'vehicles')).toEqual(['v1']);
    expect((await readChanges(dataDir)).map(({ by, kept, undone }) => [by, kept, undone])).toEqual([
      [C, true, undefined],
      [Y, true, undefined],
      [W, false, undefined],
    ]);
  });

  it('leaves the changes tentative while the launcher has not made the version current', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C });
    await run(dataDir, Y, { current: C, pending: Y });
    writeFileSync(path.join(dataDir, STATE_FILE), JSON.stringify({ current: C }));

    await keepChangesOnceCurrent({
      dataDir,
      version: Y,
      log: (m) => logs.push(m),
      checksMs: [0, 0],
    });

    expect((await readChanges(dataDir)).map((change) => change.kept)).toEqual([true, false]);
    expect(logs).toContain(
      `The launcher hasn't made ${Y} current, so its changes to the database stay tentative`,
    );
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

  it('undoes a change of a kind it does not know, and keeps what it does not know', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    await run(dataDir, Y, { current: C, pending: Y }, addVehicle('v1', 'c1'));
    // As a newer server might record its changes.
    const changes = await readChanges(dataDir);
    await writeChanges(
      dataDir,
      changes.map((change) => ({
        ...change,
        kind: change.by === Y ? 'reset' : change.kind,
        note: 'from a newer server',
      })),
    );

    const db = await start(dataDir, C, { current: C, pending: Y });

    expect(tables(db)).toEqual(['clients', 'schema_migrations']);
    expect(ids(db, 'clients')).toEqual(['c1']);
    const after = await readChanges(dataDir);
    expect(after.map(({ by, kind, note, undone }) => [by, kind, note, undone?.by])).toEqual([
      [C, 'migrate', 'from a newer server', undefined],
      [Y, 'reset', 'from a newer server', C],
    ]);
  });

  it('forgets a migration that fails, so that failing starts leave nothing behind', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    const changes = await readChanges(dataDir);
    const copies = readdirSync(path.join(dataDir, COPIES_DIR)).sort();
    const failing = migrationFolder([
      ...MIGRATIONS.slice(0, 1),
      [
        '0001_vehicles',
        "CREATE TABLE vehicles (id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES clients (id)) STRICT;\n--> statement-breakpoint\nINSERT INTO vehicles (id, client_id) VALUES ('v1', 'nobody');",
      ],
    ]);

    // Tried as an update, then as if it were current, which systemd starts again and again.
    for (const launcher of [{ current: C, pending: Y }, { current: Y }, { current: Y }]) {
      await expect(start(dataDir, Y, launcher, failing)).rejects.toThrow(
        'The migrations leave 1 rows referring to missing rows',
      );
    }

    expect(await readChanges(dataDir)).toEqual(changes);
    expect(readdirSync(path.join(dataDir, COPIES_DIR)).sort()).toEqual(copies);
    const db = await start(dataDir, C, { current: C });
    expect(tables(db)).toEqual(['clients', 'schema_migrations']);
  });

  it('changes nothing when the copy to go back to is damaged', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClient('c1'));
    await run(dataDir, Y, { current: C, pending: Y });
    await run(dataDir, Y, { current: Y }, addClient('c2'));
    const changes = await readChanges(dataDir);
    writeFileSync(path.join(dataDir, changes[1]?.copy ?? ''), 'not a database');
    const copies = readdirSync(path.join(dataDir, COPIES_DIR)).sort();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(start(dataDir, C, { current: Y, pending: C, downgrade: true })).rejects.toThrow(
        'file is not a database',
      );
    }

    expect(await readChanges(dataDir)).toEqual(changes);
    expect(readdirSync(path.join(dataDir, COPIES_DIR)).sort()).toEqual(copies);
    expect(existsSync(path.join(dataDir, `${DATABASE_FILE}.restore`))).toBe(false);
    const db = await start(dataDir, Y, { current: Y });
    expect(ids(db, 'clients')).toEqual(['c1', 'c2']);
  });

  it.each([
    [
      'is no database',
      (copy: string) => writeFileSync(copy, 'not a database'),
      /^SQLite finds backups\/database\/\S+ damaged: file is not a database$/,
    ],
    [
      'fails its integrity check',
      (copy: string) => {
        const db = openDatabase(copy);
        db.pragma('foreign_keys = OFF');
        addVehicle('v1', 'nobody')(db);
        closeDatabase(db);
      },
      /^backups\/database\/\S+ fails its integrity check: Row 1 of vehicles refers to a missing row of clients$/,
    ],
  ])(
    'starts the current version in safe mode when the copy to put back %s, and changes nothing',
    async (_, damage, message) => {
      const dataDir = temporaryDirectory();
      await run(dataDir, Y, { current: Y }, addClient('c1'));
      await run(dataDir, W, { current: Y, pending: W });
      const changes = await readChanges(dataDir);
      // The copy made before W migrated, damaged on the disk since.
      damage(path.join(dataDir, changes[1]?.copy ?? ''));
      const database = readFileSync(path.join(dataDir, DATABASE_FILE));

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const opening = start(dataDir, Y, { current: Y, pending: W });
        await expect(opening).rejects.toThrow(DatabaseDamagedError);
        await expect(opening).rejects.toThrow(message);
      }

      expect(await readChanges(dataDir)).toEqual(changes);
      expect(readFileSync(path.join(dataDir, DATABASE_FILE))).toEqual(database);
      expect(existsSync(path.join(dataDir, `${DATABASE_FILE}.restore`))).toBe(false);
    },
  );

  it('checks a database before migrating it, so that a trial records no change on a damaged one', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C }, addClients);
    damageLastPage(dataDir);
    const changes = await readChanges(dataDir);
    const copies = readdirSync(path.join(dataDir, COPIES_DIR)).sort();

    // The restart into an update is what meets the damage first, as it often is.
    await expect(start(dataDir, Y, { current: C, pending: Y })).rejects.toThrow(
      DatabaseDamagedError,
    );

    expect(await readChanges(dataDir)).toEqual(changes);
    expect(readdirSync(path.join(dataDir, COPIES_DIR)).sort()).toEqual(copies);
    // The launcher then starts C, which has nothing to undo and finds the damage: safe mode.
    await expect(start(dataDir, C, { current: C })).rejects.toThrow(DatabaseDamagedError);
  });

  it('removes what a start that stopped part way left, even when it then refuses to start', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, C, { current: C });
    await run(dataDir, Y, { current: C, pending: Y });
    await run(dataDir, Y, { current: Y });
    const copies = readdirSync(path.join(dataDir, COPIES_DIR)).sort();
    // Part of a copy never recorded, and the scratch file of a copy being put back.
    writeFileSync(path.join(dataDir, COPIES_DIR, 'interrupted.db.tmp'), 'part of a copy');
    copyFileSync(path.join(dataDir, DATABASE_FILE), path.join(dataDir, `${DATABASE_FILE}.restore`));

    await expect(start(dataDir, C, { current: Y, pending: C })).rejects.toThrow(
      SchemaMismatchError,
    );

    expect(readdirSync(path.join(dataDir, COPIES_DIR)).sort()).toEqual(copies);
    expect(existsSync(path.join(dataDir, `${DATABASE_FILE}.restore`))).toBe(false);
  });

  it('refuses a database that fails its integrity check, as damaged', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, Y, { current: Y }, (db) => {
      db.pragma('foreign_keys = OFF');
      addVehicle('v1', 'nobody')(db);
    });

    const opening = start(dataDir, Y, { current: Y });

    await expect(opening).rejects.toThrow(DatabaseDamagedError);
    await expect(opening).rejects.toThrow(
      'The database fails its integrity check: Row 1 of vehicles refers to a missing row of clients',
    );
  });

  it('refuses a file that SQLite finds is no database, as damaged', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, Y, { current: Y });
    // The header that names the file a database, overwritten.
    const file = openSync(path.join(dataDir, DATABASE_FILE), 'r+');
    writeSync(file, Buffer.alloc(16, 0x2a), 0, 16, 0);
    closeSync(file);

    const opening = start(dataDir, Y, { current: Y });

    await expect(opening).rejects.toThrow(DatabaseDamagedError);
    await expect(opening).rejects.toThrow(/^SQLite finds the database damaged: /);
  });

  it('starts the current version in safe mode on a damaged database, and fails a trial', () => {
    const damaged = new DatabaseDamagedError('The database fails its integrity check: …');
    const state = (current: string) => ({
      state: { current, previous: undefined, failed: [] },
      pending: undefined,
    });

    // In development, without the launcher, the version that runs is the current one.
    expect(startsInSafeMode(damaged, undefined, Y)).toBe(true);
    expect(startsInSafeMode(damaged, state(Y), Y)).toBe(true);
    // A trial: the launcher starts the current version in its place.
    expect(startsInSafeMode(damaged, state(C), Y)).toBe(false);
    expect(startsInSafeMode(new SchemaMismatchError('newer'), state(Y), Y)).toBe(false);
    expect(startsInSafeMode(new Error('EIO'), undefined, Y)).toBe(false);
  });

  it('refuses a database newer than the server as it is, not as damaged', async () => {
    const dataDir = temporaryDirectory();
    await run(dataDir, Y, { current: Y });

    const opening = start(dataDir, C, { current: Y });

    await expect(opening).rejects.toThrow(SchemaMismatchError);
    await expect(opening).rejects.not.toThrow(DatabaseDamagedError);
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

describe('finishing going back by hand', { timeout: 30_000 }, () => {
  // The real schema, as an older version knows it, and a newer version with one migration more.
  const OLDER = '2.0.0';
  const NEWER = '2.1.0';
  const OLDER_MIGRATIONS = loadMigrations(MIGRATIONS_DIR);
  const NEWER_MIGRATIONS: Migration[] = [
    ...OLDER_MIGRATIONS,
    {
      tag: '9999_newer',
      statements: ['CREATE TABLE newer (id TEXT PRIMARY KEY) STRICT'],
      sha256: 'e'.repeat(64),
    },
  ];
  const REVOKED_AT = TEST_NOW + 60_000;
  const RESTORED_AT = TEST_NOW + 120_000;

  function startReal(dataDir: string, version: string, launcher: Launcher): Promise<Sqlite> {
    return start(
      dataDir,
      version,
      launcher,
      version === NEWER ? NEWER_MIGRATIONS : OLDER_MIGRATIONS,
    );
  }

  /** What the start of VERSION does once the database is open, before it serves anything. */
  function finish(dataDir: string, database: Sqlite, version: string, warnings: string[] = []) {
    return finishGoingBackAtStart({
      dataDir,
      database,
      version,
      log: { warn: (message) => warnings.push(message) },
    });
  }

  /**
   * A workshop the older version set up: its owner, an office PC, a mechanic signed in on a phone,
   * and a pairing code not used yet.
   */
  async function setUp(db: Sqlite) {
    const workshopId = addWorkshop(db);
    const owner = await addUser(db, workshopId, { login: 'owner', presets: ['owner'] });
    const mechanic = await addUser(db, workshopId, { login: 'mechanic', presets: ['mechanic'] });
    const office = addDevice(db, workshopId).id;
    const phone = addDevice(db, workshopId, { kind: 'phone' }).id;
    openSession(db, { workshopId, userId: mechanic, deviceId: phone });
    db.prepare(
      `INSERT INTO pairing_codes (id, workshop_id, kind, code_hash, created_by, issuing_device_id, created_at, expires_at, used_at)
       VALUES ('code', ?, 'pc', 'code-hash', ?, ?, ?, ?, NULL)`,
    ).run(workshopId, owner, office, TEST_NOW, clock + 365 * 86_400_000);
    return { workshopId, owner, mechanic, office, phone };
  }

  /** The older version, set up, then the newer one, updated to and current. */
  async function updated(dataDir: string) {
    const older = await startReal(dataDir, OLDER, { current: OLDER });
    const workshop = await setUp(older);
    closeDatabase(older);
    closeDatabase(await startReal(dataDir, NEWER, { current: OLDER, pending: NEWER }));
    return workshop;
  }

  /** The change of going back, which its time and the copy of the database it replaced. */
  async function goingBack(dataDir: string) {
    const change = (await readChanges(dataDir)).find((each) => each.kind === 'restore');
    if (change === undefined) throw new Error('It never went back');
    return change;
  }

  it('ends every session, expires the unused pairing codes, and keeps what the database it replaced took away', async () => {
    const dataDir = temporaryDirectory();
    const { workshopId, owner, mechanic, office, phone } = await updated(dataDir);
    // Taken away after the update, so not in the copy made before it.
    const newer = await startReal(dataDir, NEWER, { current: NEWER });
    newer.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(REVOKED_AT, phone);
    newer.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").run(mechanic);
    closeDatabase(newer);

    const db = await startReal(dataDir, OLDER, { current: NEWER, pending: OLDER, downgrade: true });
    const warnings: string[] = [];
    await finish(dataDir, db, OLDER, warnings);

    const { at, copy } = await goingBack(dataDir);
    expect(db.prepare('SELECT ended_at FROM sessions').all()).toEqual([{ ended_at: at }]);
    expect(db.prepare('SELECT expires_at FROM pairing_codes').all()).toEqual([{ expires_at: at }]);
    expect(db.prepare('SELECT revoked_at FROM devices WHERE id = ?').get(phone)).toEqual({
      revoked_at: REVOKED_AT,
    });
    expect(db.prepare('SELECT status FROM users WHERE id = ?').get(mechanic)).toEqual({
      status: 'deactivated',
    });
    expect(db.prepare('SELECT action, entity_id FROM audit_log').all()).toEqual([
      { action: 'device.revoked', entity_id: phone },
      { action: 'user.deactivated', entity_id: mechanic },
      { action: 'database.went_back', entity_id: copy },
    ]);
    expect(warnings).toEqual([]);
    // In the database file, where a power loss can't take it back.
    expect(statSync(path.join(dataDir, `${DATABASE_FILE}-wal`)).size).toBe(0);

    // Signed in since, then a start that stops before it is ready: the launcher starts the older
    // version again, which finds going back finished, and never reads the copy again.
    openSession(db, { workshopId, userId: owner, deviceId: office, at: TEST_NOW + 1 });
    closeDatabase(db);
    writeFileSync(path.join(dataDir, copy), 'not a database');
    const again = await startReal(dataDir, OLDER, {
      current: NEWER,
      pending: OLDER,
      downgrade: true,
    });
    // Whatever an earlier start left in the WAL, such as a finish it committed and never folded
    // in, goes to the database file too.
    again.prepare("UPDATE devices SET name = 'Office' WHERE id = ?").run(office);
    await finish(dataDir, again, OLDER, warnings);
    expect(statSync(path.join(dataDir, `${DATABASE_FILE}-wal`)).size).toBe(0);
    expect(again.prepare('SELECT ended_at FROM sessions ORDER BY created_at').all()).toEqual([
      { ended_at: at },
      { ended_at: null },
    ]);
    expect(again.prepare('SELECT count(*) AS entries FROM audit_log').get()).toEqual({
      entries: 3,
    });
    expect(warnings).toEqual([]);
  });

  it("carries over the passwords and logins changed since, and keeps the copy's owners should none be left (docs/modules/users.md)", async () => {
    const dataDir = temporaryDirectory();
    const { workshopId, owner, mechanic } = await updated(dataDir);
    // On the newer version, the mechanic chose a new password and login, and an owner added
    // since deactivated the owner the copy knows.
    const chosen = 'scrypt$16384$8$1$c2FsdC1mb3ItdGVzdHM$a2V5LWZvci10ZXN0cw';
    const newer = await startReal(dataDir, NEWER, { current: NEWER });
    newer
      .prepare("UPDATE users SET password_hash = ?, login = 'mark.m' WHERE id = ?")
      .run(chosen, mechanic);
    await addUser(newer, workshopId, { login: 'second', presets: ['owner'] });
    newer.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").run(owner);
    closeDatabase(newer);

    const db = await startReal(dataDir, OLDER, { current: NEWER, pending: OLDER, downgrade: true });
    const warnings: string[] = [];
    await finish(dataDir, db, OLDER, warnings);

    expect(db.prepare('SELECT login, password_hash FROM users WHERE id = ?').get(mechanic)).toEqual(
      { login: 'mark.m', password_hash: chosen },
    );
    expect(db.prepare('SELECT status FROM users WHERE id = ?').get(owner)).toEqual({
      status: 'active',
    });
    expect(
      db
        .prepare("SELECT action, entity_id FROM audit_log WHERE action LIKE 'user.%' ORDER BY id")
        .all(),
    ).toEqual(
      expect.arrayContaining([
        { action: 'user.password_carried_over', entity_id: mechanic },
        { action: 'user.updated', entity_id: mechanic },
        { action: 'user.owner_kept', entity_id: owner },
      ]),
    );
    expect(warnings).toEqual([expect.stringMatching(/no active owner was left/)]);
  });

  it('keeps the devices paired since the copy was made, so that the workshop never goes without one', async () => {
    const dataDir = temporaryDirectory();
    const { workshopId, office } = await updated(dataDir);
    // On the newer version, a new PC takes the office PC's place.
    const newer = await startReal(dataDir, NEWER, { current: NEWER });
    const replacement = addDevice(newer, workshopId).id;
    // And a phone paired after the copy was made, then lost.
    const lost = addDevice(newer, workshopId, { kind: 'phone' }).id;
    newer
      .prepare('UPDATE devices SET revoked_at = ? WHERE id IN (?, ?)')
      .run(REVOKED_AT, office, lost);
    const paired = newer
      .prepare(
        'SELECT id, kind, name, credential_hash, last_seen_at, revoked_at, created_at FROM devices WHERE id = ?',
      )
      .get(replacement);
    closeDatabase(newer);

    const db = await startReal(dataDir, OLDER, { current: NEWER, pending: OLDER, downgrade: true });
    await finish(dataDir, db, OLDER);

    // Its credential works as before: whoever signs in on it can pair the others again.
    expect(
      db
        .prepare(
          'SELECT id, kind, name, credential_hash, last_seen_at, revoked_at, created_at FROM devices WHERE id = ?',
        )
        .get(replacement),
    ).toEqual(paired);
    expect(db.prepare('SELECT revoked_at FROM devices WHERE id = ?').get(office)).toEqual({
      revoked_at: REVOKED_AT,
    });
    expect(db.prepare('SELECT id FROM devices WHERE id = ?').get(lost)).toBeUndefined();
  });

  it('leaves the trial of an update alone: its migration is no going back', async () => {
    const dataDir = temporaryDirectory();
    const older = await startReal(dataDir, OLDER, { current: OLDER });
    await setUp(older);
    closeDatabase(older);

    const db = await startReal(dataDir, NEWER, { current: OLDER, pending: NEWER });
    await finish(dataDir, db, NEWER);

    expect(db.prepare('SELECT ended_at FROM sessions').all()).toEqual([{ ended_at: null }]);
    expect(db.prepare('SELECT count(*) AS entries FROM audit_log').get()).toEqual({ entries: 0 });
  });

  it('still ends every session when the copy of the database it replaced cannot be read, and says so', async () => {
    const dataDir = temporaryDirectory();
    const { phone } = await updated(dataDir);
    const newer = await startReal(dataDir, NEWER, { current: NEWER });
    newer.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(REVOKED_AT, phone);
    closeDatabase(newer);
    const db = await startReal(dataDir, OLDER, { current: NEWER, pending: OLDER, downgrade: true });
    const { at, copy } = await goingBack(dataDir);
    writeFileSync(path.join(dataDir, copy), 'not a database');
    const warnings: string[] = [];

    await finish(dataDir, db, OLDER, warnings);

    expect(db.prepare('SELECT ended_at FROM sessions').all()).toEqual([{ ended_at: at }]);
    expect(db.prepare('SELECT revoked_at FROM devices WHERE id = ?').get(phone)).toEqual({
      revoked_at: null,
    });
    expect(warnings).toEqual([
      expect.stringMatching(/, the database going back replaced, can't be read, /),
    ]);
  });

  it('leaves alone going back that became current unfinished, as a release without this leaves it', async () => {
    const dataDir = temporaryDirectory();
    await updated(dataDir);
    closeDatabase(
      await startReal(dataDir, OLDER, { current: NEWER, pending: OLDER, downgrade: true }),
    );
    // A release from before this went back without finishing it, then became current: what its
    // users did since, such as letting someone back in, stands.
    const db = await startReal(dataDir, OLDER, { current: OLDER });

    await finish(dataDir, db, OLDER);

    expect(db.prepare('SELECT ended_at FROM sessions').all()).toEqual([{ ended_at: null }]);
    expect(db.prepare('SELECT count(*) AS entries FROM audit_log').get()).toEqual({ entries: 0 });
  });

  it('finishes only the latest going back, when the newer version undid an earlier one', async () => {
    const dataDir = temporaryDirectory();
    await updated(dataDir);
    const first = await startReal(dataDir, OLDER, {
      current: NEWER,
      pending: OLDER,
      downgrade: true,
    });
    await finish(dataDir, first, OLDER);
    closeDatabase(first);
    // The older version never gets ready, the newer one undoes going back, and install.sh
    // --downgrade asks again.
    closeDatabase(
      await startReal(dataDir, NEWER, { current: NEWER, pending: OLDER, downgrade: true }),
    );
    const db = await startReal(dataDir, OLDER, { current: NEWER, pending: OLDER, downgrade: true });

    await finish(dataDir, db, OLDER);

    const latest = (await readChanges(dataDir)).findLast((change) => change.kind === 'restore');
    expect(db.prepare('SELECT ended_at FROM sessions').all()).toEqual([{ ended_at: latest?.at }]);
    expect(
      db.prepare("SELECT entity_id FROM audit_log WHERE action = 'database.went_back'").all(),
    ).toEqual([{ entity_id: latest?.copy }]);
  });

  it('finishes nothing in the database of the newer version, which undoes going back', async () => {
    const dataDir = temporaryDirectory();
    const { workshopId, owner, office } = await updated(dataDir);
    const newer = await startReal(dataDir, NEWER, { current: NEWER });
    openSession(newer, { workshopId, userId: owner, deviceId: office, at: TEST_NOW + 1 });
    closeDatabase(newer);
    const older = await startReal(dataDir, OLDER, {
      current: NEWER,
      pending: OLDER,
      downgrade: true,
    });
    await finish(dataDir, older, OLDER);
    closeDatabase(older);

    // The older version never gets ready, and the launcher starts the newer one in its place.
    const db = await startReal(dataDir, NEWER, { current: NEWER, pending: OLDER, downgrade: true });
    await finish(dataDir, db, NEWER);

    expect(db.prepare('SELECT ended_at FROM sessions').all()).toEqual([
      { ended_at: null },
      { ended_at: null },
    ]);
    expect(db.prepare('SELECT count(*) AS entries FROM audit_log').get()).toEqual({ entries: 0 });
  });

  it('ends again the sessions of a backup restored at the older schema, when going back puts back the copy made before the restore was finished', async () => {
    const dataDir = temporaryDirectory();
    const older = await startReal(dataDir, OLDER, { current: OLDER });
    const { phone } = await setUp(older);
    closeDatabase(older);
    // A backup the older version made: its database, at the older schema.
    const backup = path.join(temporaryDirectory(), 'backup.db');
    copyFileSync(path.join(dataDir, DATABASE_FILE), backup);
    closeDatabase(await startReal(dataDir, NEWER, { current: OLDER, pending: NEWER }));
    const newer = await startReal(dataDir, NEWER, { current: NEWER });
    newer.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(REVOKED_AT, phone);
    closeDatabase(newer);

    // The newer version restores the backup, as resumeRestore does: the database it replaces goes
    // aside with the record of its changes and their copies, and the backup takes its place.
    const replaced = temporaryDirectory();
    renameSync(path.join(dataDir, DATABASE_FILE), path.join(replaced, DATABASE_FILE));
    renameSync(path.join(dataDir, CHANGES_FILE), path.join(replaced, CHANGES_FILE));
    renameSync(path.join(dataDir, COPIES_DIR), path.join(replaced, 'database'));
    copyFileSync(backup, path.join(dataDir, DATABASE_FILE));
    // The start that carries it out migrates the backup, then finishes the restore in it.
    const restored = await startReal(dataDir, NEWER, { current: NEWER });
    const replacedDatabase = openDatabaseToRead(path.join(replaced, DATABASE_FILE));
    const carryOver = carryOverOf(replacedDatabase, null, unexpected);
    replacedDatabase.close();
    finishRestore(restored, {
      backup: 'motoservice-2026-12-30T00-00-00.000Z.tar.gz',
      restoredAt: RESTORED_AT,
      requestedBy: null,
      carryOver: () => carryOver,
      carryOverFailed: unexpected,
    });
    expect(restored.prepare('SELECT ended_at FROM sessions').all()).toEqual([
      { ended_at: RESTORED_AT },
    ]);
    closeDatabase(restored);

    // The newest copy at the older schema is the backup as that start found it, before the restore
    // was finished: its sessions are open again.
    const db = await startReal(dataDir, OLDER, { current: NEWER, pending: OLDER, downgrade: true });
    expect(db.prepare('SELECT ended_at FROM sessions').all()).toEqual([{ ended_at: null }]);
    await finish(dataDir, db, OLDER);

    const { at } = await goingBack(dataDir);
    expect(db.prepare('SELECT ended_at FROM sessions').all()).toEqual([{ ended_at: at }]);
    expect(db.prepare('SELECT revoked_at FROM devices WHERE id = ?').get(phone)).toEqual({
      revoked_at: REVOKED_AT,
    });
  });
});
