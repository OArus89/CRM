import { open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';

/**
 * The launcher's part of state.json in the data directory (architecture §9). Other fields, such
 * as the install ID the server writes, are kept as they are.
 */
export type LauncherState = {
  /** The version to start: the last one that became ready, or the one installed. */
  readonly current: string;
  /** The version before `current`. */
  readonly previous?: string | undefined;
  /** A staged version to try at the next start, set by the updater or install.sh. */
  readonly pending?: string | undefined;
  /** Versions that never became ready, which are never tried again automatically. */
  readonly failed: readonly string[];
};

export const STATE_FILE = 'state.json';

/** A release version, which is also its directory name under versions/. */
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

/** Reads state.json, applies `change` and writes the result, keeping fields it doesn't know. */
export async function updateState(
  dataDir: string,
  change: (state: LauncherState) => LauncherState,
): Promise<LauncherState> {
  const document = await readDocument(dataDir);
  const next = change(parseState(document, dataDir));
  const written: Record<string, unknown> = { ...document, ...next, failed: [...next.failed] };
  for (const key of ['previous', 'pending'] as const) {
    if (next[key] === undefined) delete written[key];
  }
  await writeDurably(path.join(dataDir, STATE_FILE), `${JSON.stringify(written, null, 2)}\n`);
  return next;
}

export async function readState(dataDir: string): Promise<LauncherState> {
  return parseState(await readDocument(dataDir), dataDir);
}

async function readDocument(dataDir: string): Promise<Record<string, unknown>> {
  const file = path.join(dataDir, STATE_FILE);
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
  const optional = (key: 'previous' | 'pending') =>
    document[key] === undefined || document[key] === null ? undefined : version(key, document[key]);
  const failed = document.failed ?? [];
  if (!Array.isArray(failed)) throw new Error(`${where}: failed is not a list`);
  return {
    current: version('current', document.current),
    previous: optional('previous'),
    pending: optional('pending'),
    failed: failed.map((value) => version('failed', value)),
  };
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
