import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runLauncher, type LauncherOptions } from './launcher.ts';
import { READY_MESSAGE_TYPE, RESTART_EXIT_CODE } from './protocol.ts';

/** Stand-in servers, run with the test's own Node. */
const SERVERS = {
  ready: `
    process.send({ type: '${READY_MESSAGE_TYPE}' });
    process.on('disconnect', () => process.exit(0));
    setInterval(() => {}, 1000);`,
  neverReady: `setInterval(() => {}, 1000);`,
  crashes: `process.exit(3);`,
  readyThenCrashes: `
    process.send({ type: '${READY_MESSAGE_TYPE}' });
    setTimeout(() => process.exit(4), 100);`,
  // Stages the version "1.0.1" and asks to be started again, as the updater will.
  stagesUpdate: `
    import { writeFileSync } from 'node:fs';
    import path from 'node:path';
    process.send({ type: '${READY_MESSAGE_TYPE}' });
    const file = path.join(process.env.MOTOSERVICE_DATA_DIR, 'pending.json');
    writeFileSync(file, JSON.stringify({ version: '1.0.1' }));
    setTimeout(() => process.exit(${RESTART_EXIT_CODE}), 50);`,
  // Reports ready only once it is told to stop: too late to count. On Windows a stop kills at
  // once, so only Linux (CI) sees the late message.
  readyWhenStopped: `
    process.on('SIGTERM', () => {
      process.send({ type: '${READY_MESSAGE_TYPE}' });
      setTimeout(() => process.exit(0), 200);
    });
    setInterval(() => {}, 1000);`,
  reportsEnvironment: `
    import { writeFileSync } from 'node:fs';
    import path from 'node:path';
    const env = process.env;
    writeFileSync(path.join(env.MOTOSERVICE_DATA_DIR, 'seen.json'), JSON.stringify({
      profile: env.MOTOSERVICE_PROFILE,
      bundleDir: env.MOTOSERVICE_BUNDLE_DIR,
      dataDir: env.MOTOSERVICE_DATA_DIR,
      config: env.MOTOSERVICE_CONFIG,
      execArgv: process.execArgv,
    }));
    process.send({ type: '${READY_MESSAGE_TYPE}' });
    process.on('disconnect', () => process.exit(0));
    setInterval(() => {}, 1000);`,
} as const;

type Setup = { installDir: string; dataDir: string };

/** A boot clock for the tests that count doubtful runs: MINUTES after U0 in BOOT. */
const U0 = 3_600_000;
const at =
  (minutes: number, boot = 'b1') =>
  () =>
    Promise.resolve({ boot, uptimeMs: U0 + minutes * 60_000 });

let root: string | undefined;

afterEach(async () => {
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

async function setup(
  versions: Record<string, keyof typeof SERVERS>,
  state: Record<string, unknown>,
  pending?: string,
): Promise<Setup> {
  root = await mkdtemp(path.join(os.tmpdir(), 'motoservice-launcher-'));
  const installDir = path.join(root, 'opt');
  const dataDir = path.join(root, 'data');
  for (const [version, server] of Object.entries(versions)) {
    const serverDir = path.join(installDir, 'versions', version, 'server');
    await mkdir(serverDir, { recursive: true });
    await writeFile(path.join(serverDir, 'main.mjs'), SERVERS[server]);
  }
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, 'state.json'), JSON.stringify(state));
  if (pending !== undefined) await writeFile(path.join(dataDir, 'pending.json'), pending);
  return { installDir, dataDir };
}

function launch(dirs: Setup, overrides: Partial<LauncherOptions> = {}) {
  const controller = new AbortController();
  const logs: string[] = [];
  const result = runLauncher({
    ...dirs,
    configFile: path.join(dirs.dataDir, 'config.json'),
    readyTimeoutMs: 10_000,
    attempts: 3,
    stopGraceMs: 2_000,
    signal: controller.signal,
    log: (message) => logs.push(message),
    runtime: () => process.execPath,
    inheritOutput: false,
    ...overrides,
  });
  return { controller, logs, result };
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const logged = (logs: string[], text: string) => () => logs.some((line) => line.includes(text));

/** When pending.json was written: what tells one request from the next. */
async function requestOf(dirs: Setup): Promise<number> {
  return (await stat(path.join(dirs.dataDir, 'pending.json'))).mtimeMs;
}

async function writeState(dirs: Setup, state: Record<string, unknown>): Promise<void> {
  await writeFile(path.join(dirs.dataDir, 'state.json'), JSON.stringify(state));
}

async function stateOf(dirs: Setup): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path.join(dirs.dataDir, 'state.json'), 'utf8')) as Record<
    string,
    unknown
  >;
}

describe('runLauncher', () => {
  it('starts the current version and stops it on request', async () => {
    const dirs = await setup({ '1.0.0': 'ready' }, { current: '1.0.0' });
    const { controller, logs, result } = launch(dirs);

    await until(logged(logs, '1.0.0 is ready'), 'ready');
    controller.abort();

    expect(await result).toBe(0);
  });

  it('passes the installed paths to the server', async () => {
    const dirs = await setup({ '1.0.0': 'reportsEnvironment' }, { current: '1.0.0' });
    const { controller, logs, result } = launch(dirs);

    await until(logged(logs, '1.0.0 is ready'), 'ready');
    controller.abort();
    await result;

    expect(JSON.parse(await readFile(path.join(dirs.dataDir, 'seen.json'), 'utf8'))).toEqual({
      profile: 'linux',
      bundleDir: path.join(dirs.installDir, 'versions', '1.0.0'),
      dataDir: dirs.dataDir,
      config: path.join(dirs.dataDir, 'config.json'),
      execArgv: ['--enable-source-maps'],
    });
  });

  it('makes a pending version current once it is ready, keeping fields it does not know', async () => {
    const dirs = await setup(
      { '1.0.0': 'ready', '1.0.1': 'ready' },
      { current: '1.0.0', addedLater: 'abc' },
      JSON.stringify({ version: '1.0.1' }),
    );
    const { controller, logs, result } = launch(dirs);

    await until(logged(logs, '1.0.1 is ready and is now the current version'), 'promotion');
    controller.abort();
    await result;

    expect(await stateOf(dirs)).toEqual({
      current: '1.0.1',
      previous: '1.0.0',
      failed: [],
      addedLater: 'abc',
    });
  });

  it.each([
    ['never gets ready', 'neverReady', 'was not ready within 1000 ms'],
    ['crashes before it is ready', 'crashes', 'exited (code 3) before it was ready'],
    ['reports ready only after its time is up', 'readyWhenStopped', 'was not ready within 1000 ms'],
  ] as const)('rolls back a pending version that %s', async (_case, server, reason) => {
    const dirs = await setup(
      { '1.0.0': 'ready', '1.0.1': server },
      { current: '1.0.0' },
      JSON.stringify({ version: '1.0.1' }),
    );
    // Time enough for the current version, started in its place, to get ready under load.
    const { controller, logs, result } = launch(dirs, { readyTimeoutMs: 1_000, attempts: 2 });

    await until(logged(logs, 'Rolled back to 1.0.0; 1.0.1 is marked failed'), 'the rollback');
    controller.abort();
    await result;

    expect(logs).toEqual([
      `Attempt 1 of 2: 1.0.1 ${reason}`,
      `Attempt 2 of 2: 1.0.1 ${reason}`,
      `1.0.1 never became ready (${reason}). Starting 1.0.0 in its place`,
      'Rolled back to 1.0.0; 1.0.1 is marked failed',
    ]);
    expect(await stateOf(dirs)).toEqual({ current: '1.0.0', failed: ['1.0.1'] });
  });

  it('blames no version when the current one does not start either', async () => {
    const dirs = await setup(
      { '1.0.0': 'crashes', '1.0.1': 'crashes' },
      { current: '1.0.0' },
      JSON.stringify({ version: '1.0.1' }),
    );
    const { logs, result } = launch(dirs, { attempts: 1, bootClock: at(0) });

    expect(await result).toBe(1);
    expect(logs).toEqual([
      'Attempt 1 of 1: 1.0.1 exited (code 3) before it was ready',
      '1.0.1 never became ready (exited (code 3) before it was ready). Starting 1.0.0 in its place',
      'Attempt 1 of 1: 1.0.0 exited (code 3) before it was ready',
      '1.0.0 did not start either (exited (code 3) before it was ready), so the machine may be at fault: 1.0.1 stays pending (doubtful run 1 in 0 min)',
    ]);
    expect(await stateOf(dirs)).toEqual({
      current: '1.0.0',
      failed: [],
      inconclusive: {
        version: '1.0.1',
        request: await requestOf(dirs),
        runs: 1,
        elapsedMs: 0,
        boot: 'b1',
        uptimeMs: U0,
      },
    });
  });

  it('blames the pending version only after three doubtful runs over half an hour', async () => {
    const dirs = await setup(
      { '1.0.0': 'crashes', '1.0.1': 'crashes' },
      { current: '1.0.0' },
      JSON.stringify({ version: '1.0.1' }),
    );
    // Runs seconds apart, as systemd restarts the launcher: a slow network at boot.
    for (const minute of [0, 0, 0, 1, 2]) {
      expect(await launch(dirs, { attempts: 1, bootClock: at(minute) }).result).toBe(1);
    }
    expect(await stateOf(dirs)).toMatchObject({
      failed: [],
      inconclusive: { runs: 5, elapsedMs: 2 * 60_000 },
    });

    const { logs, result } = launch(dirs, { attempts: 1, bootClock: at(30) });

    expect(await result).toBe(1);
    expect(logs.at(-1)).toBe(
      '1.0.0 did not start either (exited (code 3) before it was ready); after 6 such runs in 30 min, 1.0.1 is marked failed',
    );
    expect(await stateOf(dirs)).toEqual({ current: '1.0.0', failed: ['1.0.1'] });
  });

  it('counts a stop during the start in its place as a doubtful run', async () => {
    const dirs = await setup(
      { '1.0.0': 'neverReady', '1.0.1': 'crashes' },
      { current: '1.0.0' },
      JSON.stringify({ version: '1.0.1' }),
    );
    const { controller, logs, result } = launch(dirs, { attempts: 1, bootClock: at(0) });

    await until(logged(logs, 'Starting 1.0.0 in its place'), 'the start in its place');
    controller.abort();

    expect(await result).toBe(0);
    expect(await stateOf(dirs)).toEqual({
      current: '1.0.0',
      failed: [],
      inconclusive: {
        version: '1.0.1',
        request: await requestOf(dirs),
        runs: 1,
        elapsedMs: 0,
        boot: 'b1',
        uptimeMs: U0,
      },
    });
  });

  it('counts none of the time the machine was off', async () => {
    const dirs = await setup(
      { '1.0.0': 'crashes', '1.0.1': 'crashes' },
      { current: '1.0.0' },
      JSON.stringify({ version: '1.0.1' }),
    );
    const request = await requestOf(dirs);
    const twenty = 20 * 60_000;
    await writeState(dirs, {
      current: '1.0.0',
      failed: [],
      inconclusive: {
        version: '1.0.1',
        request,
        runs: 5,
        elapsedMs: twenty,
        boot: 'b1',
        uptimeMs: U0,
      },
    });

    // The next boot, a minute after it began: the twenty minutes so far, and nothing for the gap.
    const next = () => Promise.resolve({ boot: 'b2', uptimeMs: 60_000 });
    expect(await launch(dirs, { attempts: 1, bootClock: next }).result).toBe(1);
    expect(await stateOf(dirs)).toEqual({
      current: '1.0.0',
      failed: [],
      inconclusive: {
        version: '1.0.1',
        request,
        runs: 6,
        elapsedMs: twenty,
        boot: 'b2',
        uptimeMs: 60_000,
      },
    });
  });

  it('counts again from one for a new request of the same version', async () => {
    const dirs = await setup(
      { '1.0.0': 'crashes', '1.0.1': 'crashes' },
      { current: '1.0.0' },
      JSON.stringify({ version: '1.0.1' }),
    );
    const request = await requestOf(dirs);
    // Five doubtful runs over an hour, but for an earlier request: an earlier install.sh try.
    await writeState(dirs, {
      current: '1.0.0',
      failed: [],
      inconclusive: {
        version: '1.0.1',
        request: request - 1000,
        runs: 5,
        elapsedMs: 60 * 60_000,
        boot: 'b1',
        uptimeMs: U0,
      },
    });

    expect(await launch(dirs, { attempts: 1, bootClock: at(1) }).result).toBe(1);
    expect(await stateOf(dirs)).toEqual({
      current: '1.0.0',
      failed: [],
      inconclusive: {
        version: '1.0.1',
        request,
        runs: 1,
        elapsedMs: 0,
        boot: 'b1',
        uptimeMs: U0 + 60_000,
      },
    });
  });

  it('forgets a doubtful run once the request is withdrawn and the current version starts', async () => {
    const dirs = await setup(
      { '1.0.0': 'ready', '1.0.1': 'crashes' },
      {
        current: '1.0.0',
        failed: [],
        inconclusive: {
          version: '1.0.1',
          request: 1,
          runs: 2,
          elapsedMs: 0,
          boot: 'b1',
          uptimeMs: 0,
        },
      },
      JSON.stringify({ version: '1.0.0' }),
    );
    const { controller, logs, result } = launch(dirs);

    await until(logged(logs, '1.0.0 is ready'), 'ready');
    controller.abort();

    expect(await result).toBe(0);
    expect(await stateOf(dirs)).toEqual({ current: '1.0.0', failed: [] });
  });

  it('rolls back a pending version that is not installed', async () => {
    const dirs = await setup(
      { '1.0.0': 'ready' },
      { current: '1.0.0' },
      JSON.stringify({ version: '1.0.1' }),
    );
    const { controller, logs, result } = launch(dirs, { attempts: 1 });

    await until(logged(logs, 'Rolled back to 1.0.0; 1.0.1 is marked failed'), 'the rollback');
    controller.abort();
    await result;

    expect(await stateOf(dirs)).toEqual({ current: '1.0.0', failed: ['1.0.1'] });
  });

  it.each([
    ['failed before', { current: '1.0.0', failed: ['1.0.1'] }, '1.0.1'],
    ['already current', { current: '1.0.0', failed: [] }, '1.0.0'],
  ])('ignores a request for a version that %s', async (_case, state, requested) => {
    const dirs = await setup(
      { '1.0.0': 'ready', '1.0.1': 'neverReady' },
      state,
      JSON.stringify({ version: requested }),
    );
    const { controller, logs, result } = launch(dirs);

    await until(logged(logs, '1.0.0 is ready'), 'ready');
    controller.abort();
    await result;

    expect(logs).toEqual(['1.0.0 is ready']);
    expect(await stateOf(dirs)).toEqual(state);
  });

  it('ignores a pending.json it cannot read, and starts the current version', async () => {
    const dirs = await setup({ '1.0.0': 'ready' }, { current: '1.0.0' }, '{ "version": "../x" }');
    const { controller, logs, result } = launch(dirs);

    await until(logged(logs, '1.0.0 is ready'), 'ready');
    controller.abort();
    await result;

    expect(logs).toEqual([
      `Ignoring pending.json: ${path.join(dirs.dataDir, 'pending.json')} does not hold { "version": "<version>" }`,
      '1.0.0 is ready',
    ]);
  });

  it('never rolls back the current version, and leaves restarts to systemd', async () => {
    const dirs = await setup(
      { '1.0.0': 'ready', '1.0.1': 'neverReady' },
      { current: '1.0.1', previous: '1.0.0' },
    );
    const { logs, result } = launch(dirs, { readyTimeoutMs: 300 });

    expect(await result).toBe(1);
    expect(logs).toEqual(['1.0.1 did not start: was not ready within 300 ms']);
    expect(await stateOf(dirs)).toEqual({ current: '1.0.1', previous: '1.0.0' });
  });

  it('exits with 1 when the server stops on its own', async () => {
    const dirs = await setup({ '1.0.0': 'readyThenCrashes' }, { current: '1.0.0' });
    const { logs, result } = launch(dirs);

    expect(await result).toBe(1);
    expect(logs).toEqual(['1.0.0 is ready', 'The server stopped on its own (code 4)']);
  });

  it('starts again when the server asks to, trying the version it staged', async () => {
    const dirs = await setup({ '1.0.0': 'stagesUpdate', '1.0.1': 'ready' }, { current: '1.0.0' });
    const { controller, logs, result } = launch(dirs);

    await until(logged(logs, '1.0.1 is ready and is now the current version'), 'the update');
    controller.abort();
    await result;

    expect(logs).toEqual([
      '1.0.0 is ready',
      'The server asked to be started again',
      '1.0.1 is ready and is now the current version',
    ]);
    expect(await stateOf(dirs)).toEqual({ current: '1.0.1', previous: '1.0.0', failed: [] });
  });

  it('refuses a state.json that names a path instead of a version', async () => {
    const dirs = await setup({}, { current: '../../etc' });
    const { result } = launch(dirs);

    await expect(result).rejects.toThrow('current is not a version: "../../etc"');
  });
});
