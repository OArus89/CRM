// database-changes.json: the latest changes to the database as a whole, a migration or a copy put
// back, each with a copy of the database as it was before (architecture §9, Migrations).
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { replaceFileDurably } from '../host/index.ts';

export const CHANGES_FILE = 'database-changes.json';
/** Where the copies are, relative to the data directory, in the form database-changes.json uses. */
export const COPIES_DIR = 'backups/database';

const copyName = z.string().regex(/^backups\/database\/[\w.-]+\.db$/);

const changeSchema = z.object({
  /** The server version that made the change. */
  by: z.string(),
  /** `migrate` applied migrations; `restore` put a copy back, going back by hand. */
  kind: z.enum(['migrate', 'restore']),
  /** The database as it was before the change. */
  copy: copyName,
  /** How many migrations the database held before and after. */
  schemaBefore: z.number().int().nonnegative(),
  schemaAfter: z.number().int().nonnegative(),
  at: z.number(),
  /** Its version became current, so the change stays (architecture §8, step 6). */
  kept: z.boolean(),
  /** Another version put the copy back: which, when, and where the database it replaced went. */
  undone: z.object({ by: z.string(), at: z.number(), replaced: copyName }).optional(),
});

export type DatabaseChange = z.output<typeof changeSchema>;

const changesSchema = z.object({ changes: z.array(changeSchema) });

/** The changes, oldest first; none before the first. */
export async function readChanges(dataDir: string): Promise<DatabaseChange[]> {
  const file = path.join(dataDir, CHANGES_FILE);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  try {
    return changesSchema.parse(JSON.parse(text)).changes;
  } catch (error) {
    // Guessing could put back the wrong copy, or none, so the server doesn't start.
    throw new Error(`${file} is damaged, so the server can't tell which changes to keep`, {
      cause: error,
    });
  }
}

export async function writeChanges(
  dataDir: string,
  changes: readonly DatabaseChange[],
): Promise<void> {
  await replaceFileDurably(
    path.join(dataDir, CHANGES_FILE),
    `${JSON.stringify({ changes }, null, 2)}\n`,
  );
}
