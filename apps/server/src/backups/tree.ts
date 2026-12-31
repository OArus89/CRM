import { createHash, randomBytes } from 'node:crypto';
import { constants, createReadStream, type Dirent } from 'node:fs';
import { copyFile, link, lstat, mkdir, readdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { syncToDisk } from '../host/index.ts';
import type { BackedUpFile } from './manifest.ts';

/** A file still being written, before it is renamed into place: a backup leaves it out. */
export const WRITING_SUFFIX = '.tmp';

/**
 * Puts a snapshot of the folder SOURCE at TARGET: each of its files hard-linked, so that nothing
 * is copied, and a file replaced afterwards stays as it was. That holds because the server never
 * writes into a file there: it writes a new one under a `.tmp` name, which stays out, and renames
 * it over the old (architecture §9). A file system without hard links gets copies.
 *
 * SEEN holds the files linked so far, by device and inode. A file already in the snapshot under
 * another name is copied, since tar would write it as a link, which no backup may hold. Anything
 * but folders and files, such as a link someone planted, stays out, so that a restore never
 * brings it back. A missing SOURCE gives nothing.
 */
export async function snapshotFolder(
  source: string,
  target: string,
  seen: Set<string>,
): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await readdir(source, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  await mkdir(target);
  for (const entry of entries) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      await snapshotFolder(from, to, seen);
    } else if (entry.isFile() && !entry.name.endsWith(WRITING_SUFFIX)) {
      try {
        await linkOrCopy(from, to);
      } catch (error) {
        // Removed since the folder was read: the backup is as if it had gone before.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      // The file as the snapshot holds it, which SOURCE may have replaced since.
      const { dev, ino } = await lstat(to, { bigint: true });
      const id = `${dev}:${ino}`;
      if (seen.has(id)) await replaceWithCopy(to);
      else seen.add(id);
    }
  }
}

async function linkOrCopy(from: string, to: string): Promise<void> {
  try {
    await link(from, to);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP') {
      throw error;
    }
    await copyFile(from, to);
  }
}

async function replaceWithCopy(file: string): Promise<void> {
  const copy = `${file}.${randomBytes(6).toString('hex')}`;
  await copyFile(file, copy, constants.COPYFILE_EXCL);
  await rename(copy, file);
}

/**
 * Every file under the folder ROOT, but those whose path is in LEAVE_OUT, with its size and
 * SHA-256, sorted by path. Paths are relative to ROOT, with `/` between parts, as an archive
 * writes them. Anything but folders and files is reported in `others`.
 */
export async function describeFolder(
  root: string,
  leaveOut: readonly string[] = [],
): Promise<{ files: BackedUpFile[]; others: string[] }> {
  const files: BackedUpFile[] = [];
  const others: string[] = [];
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(entry.parentPath, entry.name);
    const relative = path.relative(root, full).split(path.sep).join('/');
    if (entry.isDirectory() || leaveOut.includes(relative)) continue;
    if (!entry.isFile()) {
      others.push(relative);
      continue;
    }
    files.push({ path: relative, size: (await stat(full)).size, sha256: await sha256Of(full) });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, others: others.sort() };
}

/** The SHA-256 of the file FILE, in hex. */
export async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** The bytes of the files under ROOT: none when it is missing. */
export async function folderSize(root: string): Promise<number> {
  let entries: Dirent[];
  try {
    entries = await readdir(root, { recursive: true, withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
  let total = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    try {
      total += (await stat(path.join(entry.parentPath, entry.name))).size;
    } catch (error) {
      // Removed since the folder was read.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return total;
}

/**
 * Writes every file and folder under ROOT, and ROOT itself, through to the disk: tar writes
 * without syncing, and a rename onto a free name doesn't flush either.
 */
export async function syncTree(root: string): Promise<void> {
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() || entry.isDirectory()) {
      await syncToDisk(path.join(entry.parentPath, entry.name));
    }
  }
  await syncToDisk(root);
}

/** BYTES in MiB, for a message. */
export function mebibytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MiB`;
}
