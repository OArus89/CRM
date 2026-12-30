// What the server reads of the launcher's files in the data directory (architecture §6, The
// launcher): the updater, and the database at start-up.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

/** The launcher's verdicts, which only the launcher writes. */
export const STATE_FILE = 'state.json';
/** A version for the launcher to try at its next start, from the updater or install.sh. */
export const PENDING_FILE = 'pending.json';

/**
 * What the server reads of state.json. It takes whatever the launcher takes
 * (apps/launcher/src/state.ts): `previous` and `failed` may be null.
 */
const stateSchema = z.object({
  current: z.string(),
  previous: z
    .string()
    .nullish()
    .transform((value) => value ?? undefined),
  failed: z
    .array(z.string())
    .nullish()
    .transform((value) => value ?? []),
});

export type LauncherState = z.output<typeof stateSchema>;

/** state.json; an installed server can't run without it, so a missing or broken one throws. */
export async function readLauncherState(dataDir: string): Promise<LauncherState> {
  return stateSchema.parse(JSON.parse(await readFile(path.join(dataDir, STATE_FILE), 'utf8')));
}

export type PendingRequest = {
  readonly version: string;
  /** Whether the updater asked: it withdraws only its own requests. */
  readonly byUpdater: boolean;
  /**
   * `install.sh --downgrade` asked, so the owner accepted losing what was written since the
   * database left this version's schema (architecture §8, step 7).
   */
  readonly downgrade: boolean;
};

/** The version pending.json asks for, if it can be read. */
export async function readPending(dataDir: string): Promise<PendingRequest | undefined> {
  try {
    const pending: unknown = JSON.parse(await readFile(path.join(dataDir, PENDING_FILE), 'utf8'));
    const { version, by, downgrade } = (pending ?? {}) as {
      version?: unknown;
      by?: unknown;
      downgrade?: unknown;
    };
    return typeof version === 'string'
      ? { version, byUpdater: by === 'updater', downgrade: downgrade === true }
      : undefined;
  } catch {
    return undefined;
  }
}
