// The real bundles, as `pnpm bundle` builds them, started the way the launcher and systemd start them.
import { spawn, type ChildProcess } from 'node:child_process';
import { copyFile, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addApp } from './app-bundle.ts';
import { fakeApkDir, fakeSignedApk } from './fake-apk.ts';
import { bundleLauncher, bundleServer } from './esbuild.ts';

const VERSION = '9.8.7-canary.6';

let root: string;
let serverBundle: string;
let launcherBundle: string;
const children: ChildProcess[] = [];

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'motoservice-bundle-'));
  serverBundle = path.join(root, 'build', 'server', 'main.mjs');
  launcherBundle = path.join(root, 'build', 'launcher.mjs');
  await bundleServer(serverBundle, VERSION);
  await bundleLauncher(launcherBundle);
}, 60_000);

afterAll(async () => {
  for (const child of children) child.kill();
  await rm(root, { recursive: true, force: true });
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
  it('starts, tells the launcher it is ready, and serves its version and its app', async () => {
    const dataDir = path.join(root, 'server-data');
    const appDir = path.join(root, 'server-app');
    await fakeApkDir(path.join(root, 'apk'), VERSION, 90_807_006, fakeSignedApk('the app'));
    await addApp(path.join(root, 'apk'), appDir, VERSION);
    const [httpsPort, bootstrapPort] = await freePorts();
    const child = spawn(process.execPath, ['--enable-source-maps', serverBundle], {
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
    await mkdir(path.join(good, 'server'), { recursive: true });
    await copyFile(serverBundle, path.join(good, 'server', 'main.mjs'));
    await addRuntime(good);
    const broken = path.join(installDir, 'versions', '9.8.8');
    await mkdir(path.join(broken, 'server'), { recursive: true });
    await writeFile(path.join(broken, 'server', 'main.mjs'), 'setInterval(() => {}, 1000);');
    await addRuntime(broken);

    await mkdir(dataDir, { recursive: true });
    await writeFile(path.join(dataDir, 'state.json'), JSON.stringify({ current: VERSION }));
    await writeFile(path.join(dataDir, 'pending.json'), JSON.stringify({ version: '9.8.8' }));
    await writeFile(configFile, JSON.stringify({ httpsPort, bootstrapPort, listen: '127.0.0.1' }));

    const launcher = spawn(process.execPath, [launcherBundle], {
      env: {
        ...process.env,
        MOTOSERVICE_INSTALL_DIR: installDir,
        MOTOSERVICE_DATA_DIR: dataDir,
        MOTOSERVICE_CONFIG: configFile,
        MOTOSERVICE_READY_TIMEOUT_MS: '1000',
      },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    children.push(launcher);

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

    const exit = new Promise<number | null>((resolve) => launcher.once('exit', resolve));
    launcher.kill('SIGTERM');
    expect(await exit).toBe(0);
  }, 60_000);
});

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
