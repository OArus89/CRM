// The real bundles, as `pnpm bundle` builds them, started the way the launcher and systemd start them.
import { spawn, type ChildProcess } from 'node:child_process';
import { cp, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addApp } from './app-bundle.ts';
import { fakeApkDir, fakeSignedApk } from './fake-apk.ts';
import { bundleLauncher, bundleServer } from './esbuild.ts';
import { NOTICES_FILE } from './notices.ts';

const VERSION = '9.8.7-canary.6';

/**
 * Migrations for the tests, in place of the committed ones: what a version finds, and an update.
 * A server reads `workshops` as it starts: one that finds none makes its default owner there
 * (architecture §6, First run), which these tables couldn't hold, so they hold a workshop.
 */
const BEFORE = {
  '0000_notes': [
    'CREATE TABLE workshops (id TEXT PRIMARY KEY) STRICT;',
    "INSERT INTO workshops (id) VALUES ('the workshop');",
    'CREATE TABLE notes (id TEXT PRIMARY KEY) STRICT;',
    "INSERT INTO notes (id) VALUES ('written before the update');",
  ].join('\n--> statement-breakpoint\n'),
};
const UPDATE = { ...BEFORE, '0001_tags': 'CREATE TABLE tags (id TEXT PRIMARY KEY) STRICT;' };

let root: string;
let serverBuild: string;
let launcherBundle: string;
const children: ChildProcess[] = [];

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'motoservice-bundle-'));
  serverBuild = path.join(root, 'build', 'bundle');
  launcherBundle = path.join(root, 'build', 'launcher.mjs');
  // For this machine, so that the server bundle runs here too.
  await bundleServer(serverBuild, VERSION, `${process.platform}-${process.arch}`);
  await bundleLauncher(launcherBundle);
}, 60_000);

/**
 * A version in DIR: the server in BUILD (by default the one built above), with MIGRATIONS
 * (tag: SQL) for the committed ones.
 */
async function addVersion(
  dir: string,
  migrations: Record<string, string>,
  build = serverBuild,
): Promise<void> {
  await cp(path.join(build, 'server'), path.join(dir, 'server'), { recursive: true });
  await mkdir(path.join(dir, 'migrations', 'meta'), { recursive: true });
  const entries = Object.keys(migrations).map((tag, idx) => ({
    idx,
    version: '6',
    when: idx,
    tag,
    breakpoints: true,
  }));
  await writeFile(
    path.join(dir, 'migrations', 'meta', '_journal.json'),
    JSON.stringify({ version: '7', dialect: 'sqlite', entries }),
  );
  for (const [tag, sql] of Object.entries(migrations)) {
    await writeFile(path.join(dir, 'migrations', `${tag}.sql`), sql);
  }
}

/** What the database in DATA_DIR holds: its tables, and the rows of `notes`. */
function readDatabase(dataDir: string): { tables: unknown[]; notes: unknown[] } {
  const db = new DatabaseSync(path.join(dataDir, 'motoservice.db'), { readOnly: true });
  try {
    return {
      tables: db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => row.name),
      notes: db
        .prepare('SELECT id FROM notes ORDER BY id')
        .all()
        .map((row) => row.id),
    };
  } finally {
    db.close();
  }
}

afterAll(async () => {
  // Windows can't delete the SQLite binary while a server that loaded it is still exiting.
  await Promise.all(
    children.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await exited;
    }),
  );
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

/** Two ports that were free a moment ago. */
async function freePorts(): Promise<[number, number]> {
  const one = async () =>
    new Promise<number>((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address() as net.AddressInfo;
        server.close(() => resolve(port));
      });
    });
  return [await one(), await one()];
}

function getMeta(
  port: number,
  ca: string,
): Promise<{ serverVersion: string; latestAppVersionCode: number | null }> {
  return new Promise((resolve, reject) => {
    https
      .get(`https://127.0.0.1:${port}/api/v1/meta`, { ca }, (response) => {
        let body = '';
        response.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
        response.on('end', () =>
          resolve(
            JSON.parse(body) as { serverVersion: string; latestAppVersionCode: number | null },
          ),
        );
      })
      .on('error', reject);
  });
}

async function eventually<T>(attempt: () => Promise<T>, what: string): Promise<T> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`, { cause: error });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

describe('server bundle', () => {
  it('ships the licence texts of the packages it bundles', async () => {
    const notices = await readFile(path.join(serverBuild, 'server', NOTICES_FILE), 'utf8');

    expect(notices).toMatch(/^MotoService CRM: the third-party software in the server, /);
    // The framework, the binding whose binary ships beside main.mjs, and a package that publishes
    // no licence text, whose text packaging/licences/ supplies.
    expect(notices).toMatch(/\nfastify \S+ \(MIT\)\n\n--- LICENSE\n\n/);
    expect(notices).toMatch(/\nbetter-sqlite3 \S+ \(MIT\)\n\n--- LICENSE\n\n/);
    // esbuild, whose helpers, such as __commonJS, are in main.mjs too.
    expect(notices).toMatch(/\nesbuild \S+ \(MIT\)\n\n--- LICENSE\.md\n\n/);
    expect(notices).toMatch(
      /\ndrizzle-orm \S+ \(Apache-2\.0\)\n\n--- LICENSE\n\n +Apache License\n/,
    );
  });

  it('migrates its database, tells the launcher it is ready, and serves its version and its app', async () => {
    const dataDir = path.join(root, 'server-data');
    const appDir = path.join(root, 'server-app');
    const versionDir = path.join(root, 'server-version');
    await addVersion(versionDir, BEFORE);
    await fakeApkDir(path.join(root, 'apk'), VERSION, 90_807_006, fakeSignedApk('the app'));
    await addApp(path.join(root, 'apk'), appDir, VERSION);
    const [httpsPort, bootstrapPort] = await freePorts();
    const server = path.join(versionDir, 'server', 'main.mjs');
    const child = spawn(process.execPath, ['--enable-source-maps', server], {
      env: {
        ...process.env,
        MOTOSERVICE_PROFILE: 'development',
        MOTOSERVICE_DATA_DIR: dataDir,
        MOTOSERVICE_WEB_DIR: path.join(root, 'no-web-client'),
        MOTOSERVICE_APP_DIR: appDir,
        MOTOSERVICE_HTTPS_PORT: String(httpsPort),
        MOTOSERVICE_BOOTSTRAP_PORT: String(bootstrapPort),
        MOTOSERVICE_LISTEN: '127.0.0.1',
      },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    children.push(child);

    const ready = await new Promise<unknown>((resolve, reject) => {
      child.once('message', resolve);
      child.once('exit', (code) => reject(new Error(`The server exited with ${code}`)));
    });
    const ca = await readFile(path.join(dataDir, 'tls', 'ca', 'ca.crt'), 'utf8');

    expect(ready).toEqual({ type: 'motoservice:ready', version: VERSION });
    // better-sqlite3 loaded its binary, and the migrations beside the server ran.
    expect(readDatabase(dataDir)).toEqual({
      tables: ['notes', 'schema_migrations', 'workshops'],
      notes: ['written before the update'],
    });
    // What packaging writes is what the server reads.
    expect(await getMeta(httpsPort, ca)).toMatchObject({
      serverVersion: VERSION,
      latestAppVersionCode: 90_807_006,
    });
    child.kill();
  }, 60_000);
});

// The launcher runs a version's own runtime, node/bin/node, which only Linux can run as named.
describe.skipIf(process.platform === 'win32')('launcher bundle', () => {
  it('rolls back a version that never gets ready, and the current version serves', async () => {
    const installDir = path.join(root, 'opt');
    const dataDir = path.join(root, 'launcher-data');
    const configFile = path.join(root, 'config.json');
    const [httpsPort, bootstrapPort] = await freePorts();

    const good = path.join(installDir, 'versions', VERSION);
    await addVersion(good, BEFORE);
    await addRuntime(good);
    const broken = path.join(installDir, 'versions', '9.8.8');
    await mkdir(path.join(broken, 'server'), { recursive: true });
    await writeFile(path.join(broken, 'server', 'main.mjs'), 'setInterval(() => {}, 1000);');
    await addRuntime(broken);

    await mkdir(dataDir, { recursive: true });
    await writeFile(path.join(dataDir, 'state.json'), JSON.stringify({ current: VERSION }));
    await writeFile(path.join(dataDir, 'pending.json'), JSON.stringify({ version: '9.8.8' }));
    await writeFile(configFile, JSON.stringify({ httpsPort, bootstrapPort, listen: '127.0.0.1' }));

    const launcher = startLauncher(installDir, dataDir, configFile);

    const ca = await eventually(
      () => readFile(path.join(dataDir, 'tls', 'ca', 'ca.crt'), 'utf8'),
      'the workshop CA',
    );
    const meta = await eventually(() => getMeta(httpsPort, ca), 'the rolled-back server');
    // The launcher records its verdict once the rolled-back server is ready, so the server may
    // answer a moment before state.json says 9.8.8 failed.
    const state = await eventually(async () => {
      const read = JSON.parse(await readFile(path.join(dataDir, 'state.json'), 'utf8')) as {
        failed?: unknown;
      };
      if (!Array.isArray(read.failed) || read.failed.length === 0)
        throw new Error('No verdict yet');
      return read;
    }, 'the verdict on 9.8.8');

    expect(meta.serverVersion).toBe(VERSION);
    expect(state).toEqual({ current: VERSION, failed: ['9.8.8'] });
    expect(await stopLauncher(launcher)).toBe(0);
  }, 90_000);

  it('puts the database back as it was when a version that migrated it never gets ready', async () => {
    const installDir = path.join(root, 'opt-db');
    const dataDir = path.join(root, 'launcher-db-data');
    const configFile = path.join(root, 'config-db.json');
    const [httpsPort, bootstrapPort] = await freePorts();
    const good = path.join(installDir, 'versions', VERSION);
    await addVersion(good, BEFORE);
    await addRuntime(good);
    // It migrates, then stops before it is ready: a broken app.json stops a server (architecture §6).
    // A bundle of its own, since a server records its changes under the version built into it.
    const brokenBuild = path.join(root, 'build', 'broken');
    await bundleServer(brokenBuild, '9.8.8', `${process.platform}-${process.arch}`);
    const broken = path.join(installDir, 'versions', '9.8.8');
    await addVersion(broken, UPDATE, brokenBuild);
    await addRuntime(broken);
    await mkdir(path.join(broken, 'app'), { recursive: true });
    await writeFile(path.join(broken, 'app', 'app.json'), '{');
    await mkdir(dataDir, { recursive: true });
    await writeFile(path.join(dataDir, 'state.json'), JSON.stringify({ current: VERSION }));
    await writeFile(configFile, JSON.stringify({ httpsPort, bootstrapPort, listen: '127.0.0.1' }));

    // The current version runs first, and makes the database.
    const before = startLauncher(installDir, dataDir, configFile);
    const ca = await eventually(
      () => readFile(path.join(dataDir, 'tls', 'ca', 'ca.crt'), 'utf8'),
      'the workshop CA',
    );
    await eventually(() => getMeta(httpsPort, ca), 'the current version');
    expect(await stopLauncher(before)).toBe(0);
    // Then the update is asked for.
    await writeFile(path.join(dataDir, 'pending.json'), JSON.stringify({ version: '9.8.8' }));
    const after = startLauncher(installDir, dataDir, configFile);
    await eventually(async () => {
      const state = JSON.parse(await readFile(path.join(dataDir, 'state.json'), 'utf8')) as {
        failed?: unknown;
      };
      if (!Array.isArray(state.failed) || state.failed.length === 0) throw new Error('No verdict');
    }, 'the verdict on 9.8.8');
    const meta = await getMeta(httpsPort, ca);
    expect(await stopLauncher(after)).toBe(0);

    expect(meta.serverVersion).toBe(VERSION);
    expect(readDatabase(dataDir)).toEqual({
      tables: ['notes', 'schema_migrations', 'workshops'],
      notes: ['written before the update'],
    });
    const { changes } = JSON.parse(
      await readFile(path.join(dataDir, 'database-changes.json'), 'utf8'),
    ) as { changes: { by: string; kept: boolean; undone?: { by: string } }[] };
    expect(changes.map(({ by, kept, undone }) => [by, kept, undone?.by])).toEqual([
      [VERSION, true, undefined],
      ['9.8.8', false, VERSION],
    ]);
  }, 90_000);
});

/**
 * How long the launcher gives each server it starts to get ready, in place of its two minutes. A
 * version made to hang uses up all of it three times over, before the current version starts in
 * its place; but the current version, started on a new data folder, makes its database, its owner
 * and its CA first, which a busy CI runner took over a second to do. Three times this, and then a
 * start, must stay well within the 30 s that eventually waits for the rollback test's CA.
 */
const READY_TIMEOUT_MS = 5_000;

/** The launcher bundle, as systemd starts it, with a short time to get ready. */
function startLauncher(installDir: string, dataDir: string, configFile: string): ChildProcess {
  const launcher = spawn(process.execPath, [launcherBundle], {
    env: {
      ...process.env,
      MOTOSERVICE_INSTALL_DIR: installDir,
      MOTOSERVICE_DATA_DIR: dataDir,
      MOTOSERVICE_CONFIG: configFile,
      MOTOSERVICE_READY_TIMEOUT_MS: String(READY_TIMEOUT_MS),
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  children.push(launcher);
  return launcher;
}

/** Stops the launcher as systemd does, and resolves to its exit code. */
async function stopLauncher(launcher: ChildProcess): Promise<number | null> {
  const exit = new Promise<number | null>((resolve) => launcher.once('exit', resolve));
  launcher.kill('SIGTERM');
  return exit;
}

/** A version's node/bin/node: the test's own Node, linked rather than copied where possible. */
async function addRuntime(bundleDir: string): Promise<void> {
  const target = path.join(bundleDir, 'node', 'bin', 'node');
  await mkdir(path.dirname(target), { recursive: true });
  try {
    await link(process.execPath, target);
  } catch {
    await symlink(process.execPath, target);
  }
}
