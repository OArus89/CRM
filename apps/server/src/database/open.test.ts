import {
  closeDatabase,
  loadMigrations,
  openDatabase,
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
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { STATE_FILE } from '../launcher-files.ts';
import { COPIES_DIR, readChanges, writeChanges } from './changes.ts';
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
