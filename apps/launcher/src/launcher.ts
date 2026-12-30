import { spawn, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isReadyMessage, RESTART_EXIT_CODE } from './protocol.ts';
import { PENDING_FILE, readPending, readState, updateState, type LauncherState } from './state.ts';

export type LauncherOptions = {
  /** /opt/motoservice: holds versions/<version>/. */
  readonly installDir: string;
  /** /var/lib/motoservice: holds state.json, and is passed to the server. */
  readonly dataDir: string;
  /** /etc/motoservice/config.json, passed to the server. */
  readonly configFile: string;
  /** How long a server may take to report ready. */
  readonly readyTimeoutMs: number;
  /** How many times a pending version is tried before it is rolled back. */
  readonly attempts: number;
  /** How long a server that is told to stop gets before it is killed. */
  readonly stopGraceMs: number;
  /** Aborted when systemd stops the service. */
  readonly signal: AbortSignal;
  readonly log: (message: string) => void;
  /** A version's Node runtime: by default its own, node/bin/node. Tests use their own. */
  readonly runtime?: (bundleDir: string) => string;
  /** Whether servers write to the launcher's output (journald). Tests turn this off. */
  readonly inheritOutput?: boolean;
  /** Which boot this is, and how long the machine has been up (systemBootTime). Tests set it. */
  readonly bootClock?: () => Promise<BootTime>;
};

export type BootTime = { readonly boot: string; readonly uptimeMs: number };

/**
 * The boot clock: no change of the wall clock moves it. Linux names each boot; elsewhere, in
 * development only, every boot looks the same and a restart shows as uptime going back.
 */
async function systemBootTime(): Promise<BootTime> {
  let boot = 'unknown';
  try {
    boot = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
  } catch {
    // Not Linux.
  }
  return { boot, uptimeMs: Math.round(os.uptime() * 1000) };
}

/**
 * How long doubtful runs have spanned by NOW: what they had spanned by the last of them, plus the
 * time since, unless the machine has restarted since, when how long it was off is unknown.
 */
function spanned(
  last:
    { readonly elapsedMs: number; readonly boot: string; readonly uptimeMs: number } | undefined,
  now: BootTime,
): number {
  if (last === undefined) return 0;
  if (last.boot !== now.boot) return last.elapsedMs;
  return last.elapsedMs + Math.max(0, now.uptimeMs - last.uptimeMs);
}

type Exit = { readonly code: number | null; readonly signal: NodeJS.Signals | null };

type Started =
  | { readonly ready: true; readonly exited: Promise<Exit> }
  | { readonly ready: false; readonly reason: string };

/** Launcher runs in a row with neither the pending nor the current version ready, and the time
 * they must span, before the pending version is blamed anyway. */
export const INCONCLUSIVE_RUNS = 3;
export const INCONCLUSIVE_WINDOW_MS = 30 * 60_000;

/**
 * Attempts at a version; how long each may take to report ready unless
 * MOTOSERVICE_READY_TIMEOUT_MS says otherwise; and how long a server told to stop gets before it
 * is killed. install.sh waits for all of them (a test compares its copies).
 */
export const START_ATTEMPTS = 3;
export const DEFAULT_READY_TIMEOUT_MS = 120_000;
export const STOP_GRACE_MS = 10_000;

/**
 * Starts the current version and supervises it (architecture §6, §8). A pending version gets
 * `attempts` tries to become ready; once it is, it becomes current. If it never does, the current
 * version starts in its place, and only if that one starts is the pending version marked failed.
 * When neither starts, the machine may be at fault (an address not up yet, a port taken), so the
 * request stays pending for the next run. After INCONCLUSIVE_RUNS such runs in a row for one
 * request, spanning at least INCONCLUSIVE_WINDOW_MS of the machine being up, the pending version
 * is marked failed anyway, so that an update can't keep the server down; systemd restarts the
 * launcher within seconds, so the window keeps a slow network at boot from using up the runs. Resolves to the
 * launcher's exit code: 0 after a stop, 1 when the current version can't start or stops on its
 * own, so that systemd restarts it.
 *
 * Rollback never applies to the current version: once a version has served requests, going back
 * could lose data (architecture §8, step 7).
 */
export async function runLauncher(options: LauncherOptions): Promise<number> {
  const { dataDir, signal, log } = options;
  while (!signal.aborted) {
    const state = await readState(dataDir);
    const request = await pendingRequest(options, state);

    let exited: Promise<Exit>;
    if (request !== undefined) {
      const candidate = request.version;
      const started = await startWithAttempts(options, candidate);
      if (signal.aborted) return stopped(started);
      if (started.ready) {
        await updateState(dataDir, (fresh) => ({
          ...fresh,
          previous: fresh.current,
          current: candidate,
          inconclusive: undefined,
        }));
        log(`${candidate} is ready and is now the current version`);
        exited = started.exited;
      } else {
        // Once the server has a database, the backup the pending version made before migrating
        // must be restored before this start (architecture §8, step 6): #20. That restore keeps
        // the comparison fair: a version that migrated the database would otherwise leave the
        // current version unable to start, and would never be blamed.
        // The run counts as doubtful before the current version starts, so that a stop or a
        // reboot during that start can't leave the pending version without a verdict. How long
        // the runs span is measured on the boot clock, which NTP setting the wall clock right
        // can't move.
        const bootClock = options.bootClock ?? systemBootTime;
        // Runs count for one request: install.sh and the updater write a new one for each try.
        const earlier =
          state.inconclusive?.version === candidate &&
          state.inconclusive.request === request.requestedAt
            ? state.inconclusive
            : undefined;
        const runs = (earlier?.runs ?? 0) + 1;
        const counted = await bootClock();
        const record = { elapsedMs: spanned(earlier, counted), ...counted };
        await updateState(dataDir, (fresh) => ({
          ...fresh,
          inconclusive: { version: candidate, request: request.requestedAt, runs, ...record },
        }));
        log(
          `${candidate} never became ready (${started.reason}). Starting ${state.current} in its place`,
        );
        const fallback = await startWithAttempts(options, state.current);
        if (signal.aborted) return stopped(fallback);
        if (!fallback.ready) {
          const elapsed = spanned(record, await bootClock());
          const minutes = Math.floor(elapsed / 60_000);
          if (runs < INCONCLUSIVE_RUNS || elapsed < INCONCLUSIVE_WINDOW_MS) {
            log(
              `${state.current} did not start either (${fallback.reason}), so the machine may be at fault: ${candidate} stays pending (doubtful run ${runs} in ${minutes} min)`,
            );
          } else {
            await updateState(dataDir, (fresh) => ({
              ...fresh,
              failed: [...fresh.failed, candidate],
              inconclusive: undefined,
            }));
            log(
              `${state.current} did not start either (${fallback.reason}); after ${runs} such runs in ${minutes} min, ${candidate} is marked failed`,
            );
          }
          return 1;
        }
        await updateState(dataDir, (fresh) => ({
          ...fresh,
          failed: [...fresh.failed, candidate],
          inconclusive: undefined,
        }));
        log(`Rolled back to ${state.current}; ${candidate} is marked failed`);
        exited = fallback.exited;
      }
    } else {
      const started = await start(options, state.current);
      if (signal.aborted) return stopped(started);
      if (!started.ready) {
        log(`${state.current} did not start: ${started.reason}`);
        return 1;
      }
      log(`${state.current} is ready`);
      // A request withdrawn while it was in doubt: its count starts again if it comes back.
      if (state.inconclusive !== undefined) {
        await updateState(dataDir, (fresh) => ({ ...fresh, inconclusive: undefined }));
      }
      exited = started.exited;
    }

    const exit = await exited;
    if (signal.aborted) return 0;
    if (exit.code === RESTART_EXIT_CODE) {
      log('The server asked to be started again');
      continue;
    }
    log(`The server stopped on its own (${describe(exit)})`);
    return 1;
  }
  return 0;
}

/** The version pending.json asks for, unless that request is spent: current, or failed before. */
async function pendingRequest(
  options: LauncherOptions,
  state: LauncherState,
): Promise<{ version: string; requestedAt: number } | undefined> {
  const pending = await readPending(options.dataDir);
  if (pending.problem !== undefined) {
    options.log(`Ignoring ${PENDING_FILE}: ${pending.problem}`);
    return undefined;
  }
  const { version, requestedAt } = pending;
  if (
    version === undefined ||
    requestedAt === undefined ||
    version === state.current ||
    state.failed.includes(version)
  ) {
    return undefined;
  }
  return { version, requestedAt };
}

/** After a stop request: waits until the server has exited, so systemd never has to kill it. */
async function stopped(started: Started): Promise<number> {
  if (started.ready) await started.exited;
  return 0;
}

async function startWithAttempts(options: LauncherOptions, version: string): Promise<Started> {
  let reason = 'not tried';
  for (let attempt = 1; attempt <= options.attempts && !options.signal.aborted; attempt += 1) {
    const started = await start(options, version);
    if (started.ready) return started;
    reason = started.reason;
    options.log(`Attempt ${attempt} of ${options.attempts}: ${version} ${reason}`);
  }
  return { ready: false, reason };
}

/** Starts one server and resolves once it is ready, or once it has exited without getting ready. */
function start(options: LauncherOptions, version: string): Promise<Started> {
  const bundleDir = path.join(options.installDir, 'versions', version);
  const runtime = options.runtime?.(bundleDir) ?? path.join(bundleDir, 'node', 'bin', 'node');
  const output = options.inheritOutput === false ? 'ignore' : 'inherit';
  const child = spawn(
    runtime,
    ['--enable-source-maps', path.join(bundleDir, 'server', 'main.mjs')],
    {
      cwd: options.installDir,
      env: {
        ...process.env,
        MOTOSERVICE_PROFILE: 'linux',
        MOTOSERVICE_BUNDLE_DIR: bundleDir,
        MOTOSERVICE_DATA_DIR: options.dataDir,
        MOTOSERVICE_CONFIG: options.configFile,
      },
      stdio: ['ignore', output, output, 'ipc'],
    },
  );

  let failure: string | undefined;
  const exited = new Promise<Exit>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', (error) => {
      failure ??= `could not be started: ${error.message}`;
      // Without a process there is no exit event to wait for.
      if (child.pid === undefined) resolve({ code: null, signal: null });
    });
  });

  // The server lives until it exits, so stopping the launcher stops it.
  const stopOnAbort = () => stopChild(child, options.stopGraceMs);
  options.signal.addEventListener('abort', stopOnAbort, { once: true });
  void exited.then(() => options.signal.removeEventListener('abort', stopOnAbort));
  if (options.signal.aborted) stopOnAbort();

  return new Promise<Started>((resolve) => {
    const timer = setTimeout(() => {
      failure ??= `was not ready within ${options.readyTimeoutMs} ms`;
      child.off('message', onMessage);
      stopChild(child, options.stopGraceMs);
    }, options.readyTimeoutMs);
    function onMessage(message: unknown): void {
      // A server ruled failed stays failed, even if it reports ready while it is being stopped.
      if (failure !== undefined || !isReadyMessage(message)) return;
      clearTimeout(timer);
      child.off('message', onMessage);
      resolve({ ready: true, exited });
    }
    child.on('message', onMessage);
    void exited.then((exit) => {
      clearTimeout(timer);
      resolve({
        ready: false,
        reason: failure ?? `exited (${describe(exit)}) before it was ready`,
      });
    });
  });
}

/** SIGTERM, then SIGKILL if the server is still running after the grace period. */
function stopChild(child: ChildProcess, graceMs: number): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  const kill = setTimeout(() => child.kill('SIGKILL'), graceMs);
  kill.unref();
  child.once('exit', () => clearTimeout(kill));
}

function describe(exit: Exit): string {
  if (exit.signal !== null) return `signal ${exit.signal}`;
  return exit.code === null ? 'no exit code' : `code ${exit.code}`;
}
