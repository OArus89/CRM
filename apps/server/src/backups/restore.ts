import type { Migration } from '@motoservice/db';
import { access, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { syncToDisk } from '../host/index.ts';
import { CHANGES_FILE, COPIES_DIR } from '../database/changes.ts';
import { DATABASE_FILE } from '../database/open.ts';
import { BACKED_UP_FOLDERS, BACKUPS_DIR, BackupError, DATABASE_ENTRY } from './manifest.ts';
import { checkUnpacked, unpackBackup } from './verify.ts';

export type RestoreOptions = {
  readonly dataDir: string;
  /** The server's migrations: a backup whose database doesn't suit them is refused. */
  readonly migrations: readonly Migration[];
  readonly now: number;
};

/**
 * What a restore sets aside, as it is named in the data folder: the database with its WAL, the
 * record of the changes made to it and their copies, and the backed-up folders. The record and the
 * copies belong to the database they set aside: the restored one is where the next start begins.
 */
const SET_ASIDE = [
  DATABASE_FILE,
  `${DATABASE_FILE}-wal`,
  `${DATABASE_FILE}-shm`,
  // Never left in WAL mode, but SQLite would roll it into the restored database.
  `${DATABASE_FILE}-journal`,
  CHANGES_FILE,
  COPIES_DIR,
  ...BACKED_UP_FOLDERS,
] as const;

/**
 * Restores the backup FILE into the data folder (architecture §15), which may be another
 * machine's, with the server stopped: its database must not be open. The backup is unpacked and
 * checked first; one that fails its check throws a BackupError, and nothing changes. What it
 * replaces moves to backups/replaced-<time>/, which is returned. Should a move fail, what moved
 * goes back. At the next start the server migrates the restored database, if it is older, as it
 * does after an update.
 */
export async function restoreBackup(
  file: string,
  options: RestoreOptions,
): Promise<{ readonly replaced: string }> {
  const { dataDir } = options;
  const backupsDir = path.join(dataDir, BACKUPS_DIR);
  await mkdir(backupsDir, { recursive: true });
  const unpacked = await unpackBackup(file, backupsDir);
  try {
    const check = await checkUnpacked(unpacked, options.migrations);
    if (check.problems.length > 0) {
      throw new BackupError(
        `${path.basename(file)} can't be restored: ${check.problems.join('; ')}`,
      );
    }

    const replaced = path.join(
      backupsDir,
      `replaced-${new Date(options.now).toISOString().replaceAll(':', '-')}`,
    );
    await mkdir(replaced);
    await mkdir(path.join(replaced, path.dirname(COPIES_DIR)), { recursive: true });
    const setAside: string[] = [];
    const broughtIn: string[] = [];
    try {
      for (const name of SET_ASIDE) {
        if (!(await exists(path.join(dataDir, name)))) continue;
        await rename(path.join(dataDir, name), path.join(replaced, name));
        setAside.push(name);
      }
      const incoming: [from: string, to: string][] = [
        [DATABASE_ENTRY, DATABASE_FILE],
        ...BACKED_UP_FOLDERS.map((folder): [string, string] => [folder, folder]),
      ];
      for (const [from, to] of incoming) {
        if (!(await exists(path.join(unpacked, from)))) continue;
        await rename(path.join(unpacked, from), path.join(dataDir, to));
        broughtIn.push(to);
      }
    } catch (error) {
      // The backup's files go, which the archive still holds, and what they replaced comes back.
      for (const name of broughtIn) {
        await rm(path.join(dataDir, name), { recursive: true, force: true }).catch(() => undefined);
      }
      for (const name of setAside.reverse()) {
        await rename(path.join(replaced, name), path.join(dataDir, name)).catch(() => undefined);
      }
      throw error;
    }
    await syncToDisk(dataDir);
    await syncToDisk(replaced);
    return { replaced };
  } finally {
    await rm(unpacked, { recursive: true, force: true });
  }
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}
