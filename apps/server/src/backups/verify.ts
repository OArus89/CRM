import {
  closeDatabase,
  integrityProblems,
  openDatabase,
  planMigrations,
  type Migration,
} from '@motoservice/db';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import * as tar from 'tar';
import {
  BackupError,
  DATABASE_ENTRY,
  isBackedUpFolder,
  isBackedUpPath,
  MANIFEST_ENTRY,
  parseManifest,
  type BackupManifest,
} from './manifest.ts';
import { describeFolder } from './tree.ts';

/** What checking a backup found: its manifest, if it could be read, and what is wrong with it. */
export type BackupCheck = {
  readonly manifest?: BackupManifest | undefined;
  /** None when the backup is sound. */
  readonly problems: readonly string[];
};

/**
 * Checks the backup FILE without restoring it (architecture §15): it is unpacked into a scratch
 * folder in SCRATCH_DIR, then checked as `checkUnpacked` does, and the scratch folder goes. What
 * is wrong with the backup is reported; what goes wrong on the server, such as a missing FILE or a
 * full disk, is thrown.
 */
export async function verifyBackup(
  file: string,
  options: { readonly scratchDir: string; readonly migrations: readonly Migration[] },
): Promise<BackupCheck> {
  let unpacked: string;
  try {
    unpacked = await unpackBackup(file, options.scratchDir);
  } catch (error) {
    if (error instanceof BackupError) return { problems: [error.message] };
    throw error;
  }
  try {
    return await checkUnpacked(unpacked, options.migrations);
  } finally {
    await rm(unpacked, { recursive: true, force: true });
  }
}

/** The most a manifest may take: one that lists half a million files takes about 64 MiB. */
export const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;

/** The most problems a check lists: it counts the rest, so that what it reports stays short. */
export const MAX_PROBLEMS = 20;

/** The most of a path a problem shows: a path in an archive can take a megabyte. */
const MAX_SHOWN = 200;

/** The most a problem takes: one can quote what a backup's database holds, such as its tables. */
const MAX_PROBLEM_CHARACTERS = 500;

/** TEXT, cut short after MAX characters. */
function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}...`;
}

/** ENTRY as a problem shows it: cut short after MAX_SHOWN characters. */
function shown(entry: string): string {
  return cut(entry, MAX_SHOWN);
}

/** How unpackBackup and readManifest bound what they read. */
export interface UnpackLimits {
  /**
   * The backup's manifest, read before: only the files it lists come out, each once and at its
   * size, and the folders that hold them. So a backup made to fill the disk, with bytes or with
   * files, can't take more room than the server made for it.
   */
  readonly manifest?: BackupManifest;
  readonly maxManifestBytes?: number;
}

/**
 * Unpacks the backup FILE into a new folder in INTO_DIR, and returns that folder. Only the
 * manifest, the database and the files and folders under a backup's folders come out: any other
 * entry, such as a link or a path outside, makes it throw a BackupError that names the first, and
 * nothing stays. So do an archive that can't be read, such as one cut short, and one that holds
 * more than LIMITS.
 */
export async function unpackBackup(
  file: string,
  intoDir: string,
  limits: UnpackLimits = {},
): Promise<string> {
  const maxManifestBytes = limits.maxManifestBytes ?? MAX_MANIFEST_BYTES;
  const listed =
    limits.manifest === undefined
      ? undefined
      : new Map(limits.manifest.files.map((listedFile) => [listedFile.path, listedFile.size]));
  const folders = listed === undefined ? undefined : foldersOf(listed.keys());
  const unpacked = await mkdtemp(path.join(intoDir, '.unpack-'));
  try {
    const seen = new Set<string>();
    // Why the first entry refused was: once set, nothing more comes out.
    let refusal: string | undefined;
    await tar.x({
      file,
      cwd: unpacked,
      strict: true,
      filter: (entry, { type, size }) => {
        if (refusal !== undefined) return false;
        if (type === 'File' && entry === MANIFEST_ENTRY) {
          if (size <= maxManifestBytes) return true;
          refusal = `its manifest takes ${size} bytes, more than a manifest may (${maxManifestBytes})`;
          return false;
        }
        const allowed =
          type === 'File' ? isBackedUpPath(entry) : type === 'Directory' && isBackedUpFolder(entry);
        if (!allowed) {
          refusal = `it holds what no backup holds: ${shown(entry)}`;
          return false;
        }
        if (listed === undefined || folders === undefined) return true;
        if (type === 'Directory') {
          if (folders.has(entry.replace(/\/$/, ''))) return true;
          refusal = `it holds the folder ${shown(entry)}, which holds nothing its manifest lists`;
          return false;
        }
        const listedSize = listed.get(entry);
        if (listedSize === undefined) {
          refusal = `it holds ${shown(entry)}, which its manifest doesn't list`;
          return false;
        }
        if (seen.has(entry)) {
          refusal = `it holds ${shown(entry)} more than once`;
          return false;
        }
        seen.add(entry);
        if (listedSize !== size) {
          refusal = `it holds ${shown(entry)} at ${size} bytes, where its manifest lists ${listedSize}`;
          return false;
        }
        return true;
      },
    });
    if (refusal !== undefined) throw new BackupError(refusal);
    return unpacked;
  } catch (error) {
    await rm(unpacked, { recursive: true, force: true });
    throw isUnreadable(error) ? new BackupError(`it can't be read: ${String(error)}`) : error;
  }
}

/** Every folder that holds one of PATHS, at any depth, as a tar entry names it, without a slash. */
function foldersOf(paths: Iterable<string>): Set<string> {
  const folders = new Set<string>();
  for (const file of paths) {
    const parts = file.split('/');
    for (let depth = 1; depth < parts.length; depth += 1) {
      folders.add(parts.slice(0, depth).join('/'));
    }
  }
  return folders;
}

/**
 * The manifest of the backup FILE, from its first entry, without unpacking the rest: so that what
 * unpacking it takes is known before anything is unpacked. Throws a BackupError when the archive
 * can't be read, or doesn't start with a manifest that can; what goes wrong on the server, such as
 * a missing file, throws as it is.
 */
export async function readManifest(
  file: string,
  limits: Pick<UnpackLimits, 'maxManifestBytes'> = {},
): Promise<BackupManifest> {
  const maxManifestBytes = limits.maxManifestBytes ?? MAX_MANIFEST_BYTES;
  const reader = tar.entries(createReadStream(file));
  try {
    const first = await reader.next();
    if (first.done === true || first.value.path !== MANIFEST_ENTRY) {
      throw new BackupError("it doesn't start with its manifest");
    }
    // Read whole, so no larger than a manifest may be.
    if (first.value.size > maxManifestBytes) {
      throw new BackupError(
        `its manifest takes ${first.value.size} bytes, more than a manifest may (${maxManifestBytes})`,
      );
    }
    return parseManifest(await first.value.text());
  } catch (error) {
    throw isUnreadable(error) ? new BackupError(`it can't be read: ${String(error)}`) : error;
  } finally {
    await reader.return?.();
  }
}

/** An error of tar or zlib about the archive's content, not of the file system. */
function isUnreadable(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && (code.startsWith('TAR_') || code.startsWith('Z_'));
}

/**
 * Checks an unpacked backup: its manifest; each file it lists, there with its size and SHA-256,
 * and nothing else; then its database, which must suit MIGRATIONS (none newer, none changed) and
 * pass `PRAGMA integrity_check` and `foreign_key_check`. Opening the database for the check turns
 * on WAL in the copy, as the server does with its own. It lists at most MAX_PROBLEMS problems, each
 * cut short after MAX_PROBLEM_CHARACTERS, then how many more it found.
 */
export async function checkUnpacked(
  unpacked: string,
  migrations: readonly Migration[],
): Promise<BackupCheck> {
  const problems: string[] = [];
  let more = 0;
  const note = (problem: string) => {
    if (problems.length < MAX_PROBLEMS) problems.push(cut(problem, MAX_PROBLEM_CHARACTERS));
    else more += 1;
  };
  const reported = () => (more === 0 ? problems : [...problems, `and ${more} more`]);

  let manifest: BackupManifest;
  try {
    manifest = parseManifest(await readFile(path.join(unpacked, MANIFEST_ENTRY), 'utf8'));
  } catch (error) {
    note(
      error instanceof BackupError
        ? error.message
        : `its manifest is missing or can't be read: ${String(error)}`,
    );
    return { problems: reported() };
  }

  let described: Awaited<ReturnType<typeof describeFolder>>;
  try {
    described = await describeFolder(unpacked, [MANIFEST_ENTRY]);
  } catch (error) {
    // Its own modes can make a file unreadable, such as one of mode 000; anything else is the
    // server's.
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EACCES' && code !== 'EPERM') throw error;
    note(`its files can't be read: ${String(error)}`);
    return { manifest, problems: reported() };
  }
  const { files, others } = described;
  const found = new Map(files.map((entry) => [entry.path, entry]));
  for (const expected of manifest.files) {
    const actual = found.get(expected.path);
    if (actual === undefined) {
      note(`${shown(expected.path)} is missing`);
    } else if (actual.size !== expected.size || actual.sha256 !== expected.sha256) {
      note(`${shown(expected.path)} is not as it was saved`);
    }
    found.delete(expected.path);
  }
  for (const extra of [...found.keys(), ...others]) note(`${shown(extra)} is not in its manifest`);
  if (!manifest.files.some((entry) => entry.path === DATABASE_ENTRY)) {
    note('it holds no database');
  }
  if (problems.length > 0) return { manifest, problems: reported() };

  try {
    const db = openDatabase(path.join(unpacked, DATABASE_ENTRY));
    try {
      const plan = planMigrations(db, migrations);
      if (plan.schemaVersion !== manifest.schemaVersion) {
        note(
          `its database has schema version ${plan.schemaVersion}, not ${manifest.schemaVersion} as its manifest says`,
        );
      }
      for (const problem of integrityProblems(db)) note(problem);
    } finally {
      closeDatabase(db);
    }
  } catch (error) {
    note(`its database can't be used: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { manifest, problems: reported() };
}
