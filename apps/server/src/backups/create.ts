import { backupDatabase, schemaVersion, type Sqlite } from '@motoservice/db';
import { link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as tar from 'tar';
import { syncToDisk } from '../host/index.ts';
import {
  BACKED_UP_FOLDERS,
  BACKUPS_DIR,
  backupFileName,
  DATABASE_ENTRY,
  MANIFEST_ENTRY,
  type BackupManifest,
} from './manifest.ts';
import { describeFolder, snapshotFolder } from './tree.ts';

/** The archive while it is made, in the staging folder. */
const PARTIAL_ARCHIVE = '.archive.tar.gz';

export type BackupOptions = {
  /** The server's database, which stays open and in use. */
  readonly db: Sqlite;
  readonly dataDir: string;
  /** This server's version, for the manifest. */
  readonly appVersion: string;
  readonly now: number;
  /**
   * Checks the finished archive, as ARCHIVE, before it gets its name: what it throws stops the
   * backup, and nothing is left.
   */
  readonly check?: ((archive: string) => Promise<void>) | undefined;
};

/**
 * Makes a backup in the data folder's backups/ (architecture §15): a gzipped tar archive of an
 * online copy of the database, `tls/` and `attachments/`, with the manifest as its first entry.
 * The database stays in use meanwhile. The folders are taken file by file, as hard links: what the
 * server replaces meanwhile stays as it was (`snapshotFolder`). The archive gets its name only
 * once it is complete, on the disk and checked, and never replaces another.
 */
export async function createBackup(
  options: BackupOptions,
): Promise<{ file: string; manifest: BackupManifest }> {
  const backupsDir = path.join(options.dataDir, BACKUPS_DIR);
  await mkdir(backupsDir, { recursive: true });
  const staging = await mkdtemp(path.join(backupsDir, '.staging-'));
  try {
    await backupDatabase(options.db, path.join(staging, DATABASE_ENTRY));
    const seen = new Set<string>();
    for (const folder of BACKED_UP_FOLDERS) {
      await snapshotFolder(path.join(options.dataDir, folder), path.join(staging, folder), seen);
    }
    const { files } = await describeFolder(staging);
    const manifest: BackupManifest = {
      format: 1,
      appVersion: options.appVersion,
      // Migrations run only before the server serves, so the copy has the schema it has.
      schemaVersion: schemaVersion(options.db),
      createdAt: options.now,
      files,
    };
    await writeFile(path.join(staging, MANIFEST_ENTRY), `${JSON.stringify(manifest, null, 2)}\n`);

    const file = path.join(backupsDir, backupFileName(options.now));
    // Made in the staging folder, out of the archive's own list, so that it goes with the folder.
    const partial = path.join(staging, PARTIAL_ARCHIVE);
    // Strict, so that a file that went missing stops it. Readable by the service user alone,
    // since it holds the CA's private key.
    await tar.c(
      { file: partial, cwd: staging, gzip: true, portable: true, strict: true, mode: 0o600 },
      [MANIFEST_ENTRY, ...files.map((entry) => entry.path)],
    );
    await syncToDisk(partial);
    // What the archive now holds, before the check unpacks it once more beside.
    for (const entry of [MANIFEST_ENTRY, DATABASE_ENTRY, ...BACKED_UP_FOLDERS]) {
      await rm(path.join(staging, entry), { recursive: true, force: true });
    }
    await options.check?.(partial);
    // A link, not a rename, so that a backup of the same name is never replaced.
    await link(partial, file);
    await syncToDisk(backupsDir);
    return { file, manifest };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
