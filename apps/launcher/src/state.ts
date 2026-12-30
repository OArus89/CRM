import { open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';

/**
 * state.json in the data directory (architecture §9). install.sh writes the first one; after
 * that only the launcher writes it, so no write can undo another.
 */
export type LauncherState = {
  /** The version to start: the last one that became ready, or the one installed. */
  readonly current: string;
  /** The version before `current`. */
  readonly previous?: string | undefined;
  /** Versions that never became ready, which are never tried again automatically. */
  readonly failed: readonly string[];
  /**
   * A pending request (its version, and when pending.json was written, which tells one request
   * from the next), how many launcher runs in a row ended with neither it nor the current version
   * ready, and how long they have spanned on the boot clock (see runLauncher).
   */
  readonly inconclusive?:
    | {
        readonly version: string;
        readonly request: number;
        readonly runs: number;
        readonly elapsedMs: number;
        /** The boot of the last of the runs, and how long the machine had been up then. */
        readonly boot: string;
        readonly uptimeMs: number;
      }
    | undefined;
};

export const STATE_FILE = 'state.json';

/**
 * `{ "version": "1.4.1" }`: a version to try at the next start, written by the updater or
 * install.sh. The launcher only reads it. A request is spent once its version is current or has
 * failed, so nobody has to remove it.
 */
export const PENDING_FILE = 'pending.json';

/** A release version, which is also its directory name under versions/. */
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

export async function readState(dataDir: string): Promise<LauncherState> {
  return parseState(await readDocument(path.join(dataDir, STATE_FILE)), dataDir);
}

/**
 * Reads state.json, applies `change` and writes the result. Fields it doesn't know, which a newer
 * launcher may have written, are kept.
 */
export async function updateState(
  dataDir: string,
  change: (state: LauncherState) => LauncherState,
): Promise<LauncherState> {
  const document = await readDocument(path.join(dataDir, STATE_FILE));
  const next = change(parseState(document, dataDir));
  const written: Record<string, unknown> = { ...document, ...next, failed: [...next.failed] };
  if (next.previous === undefined) delete written.previous;
  if (next.inconclusive === undefined) delete written.inconclusive;
  await writeDurably(path.join(dataDir, STATE_FILE), `${JSON.stringify(written, null, 2)}\n`);
  return next;
}

/** The version pending.json asks for, if any. A broken request is reported, never fatal. */
/**
 * The pending request: its version, and when it was written (the file's modification time, read
 * from the same open file as its content), which tells one request from the next.
 */
export async function readPending(dataDir: string): Promise<{
  readonly version?: string;
  readonly requestedAt?: number;
  readonly problem?: string;
}> {
  const file = path.join(dataDir, PENDING_FILE);
  let text: string;
  let requestedAt: number;
  try {
    const handle = await open(file, 'r');
    try {
      requestedAt = (await handle.stat()).mtimeMs;
      text = await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {};
    throw error;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && 'version' in parsed) {
      const { version } = parsed;
      if (typeof version === 'string' && VERSION.test(version)) return { version, requestedAt };
    }
  } catch {
    // Reported below.
  }
  return { problem: `${file} does not hold { "version": "<version>" }` };
}

async function readDocument(file: string): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read ${file}; install.sh creates it`, { cause: error });
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${file} is not a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

function parseState(document: Record<string, unknown>, dataDir: string): LauncherState {
  const where = path.join(dataDir, STATE_FILE);
  const version = (key: string, value: unknown): string => {
    if (typeof value !== 'string' || !VERSION.test(value)) {
      throw new Error(`${where}: ${key} is not a version: ${JSON.stringify(value)}`);
    }
    return value;
  };
  const failed = document.failed ?? [];
  if (!Array.isArray(failed)) throw new Error(`${where}: failed is not a list`);
  return {
    current: version('current', document.current),
    previous:
      document.previous === undefined || document.previous === null
        ? undefined
        : version('previous', document.previous),
    failed: failed.map((value) => version('failed', value)),
    inconclusive: parseInconclusive(document.inconclusive),
  };
}

/** Only a count, so a malformed value is dropped rather than refused. */
function parseInconclusive(value: unknown): LauncherState['inconclusive'] {
  if (typeof value !== 'object' || value === null) return undefined;
  const { version, request, runs, elapsedMs, boot, uptimeMs } = value as Record<string, unknown>;
  const count = (number: unknown) => Number.isSafeInteger(number) && Number(number) >= 0;
  return typeof version === 'string' &&
    VERSION.test(version) &&
    typeof request === 'number' &&
    Number.isFinite(request) &&
    count(runs) &&
    count(elapsedMs) &&
    typeof boot === 'string' &&
    count(uptimeMs)
    ? {
        version,
        request,
        runs: Number(runs),
        elapsedMs: Number(elapsedMs),
        boot,
        uptimeMs: Number(uptimeMs),
      }
    : undefined;
}

/** Old or new content after a crash or power loss, never a torn file. */
async function writeDurably(file: string, content: string): Promise<void> {
  const temporary = `${file}.tmp`;
  await rm(temporary, { force: true });
  const handle = await open(temporary, 'wx', 0o644);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
  await syncDirectory(path.dirname(file));
}

async function syncDirectory(dir: string): Promise<void> {
  let handle;
  try {
    handle = await open(dir, 'r');
  } catch {
    return; // Windows can't open a directory; this matters only on Linux.
  }
  try {
    await handle.sync();
  } catch {
    // Some file systems can't flush a directory.
  } finally {
    await handle.close();
  }
}
