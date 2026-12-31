import { createHash } from 'node:crypto';
import { createReadStream, type Dirent } from 'node:fs';
import { copyFile, link, mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { BackedUpFile } from './manifest.ts';

/**
 * Puts a snapshot of the folder SOURCE at TARGET: each of its files hard-linked, so that nothing
 * is copied and a file replaced afterwards, as files are replaced by renaming, stays as it was.
 * A file system without hard links gets copies. Anything but folders and files, such as a link
 * someone planted, stays out, so that a restore never brings it back. A missing SOURCE gives
 * nothing.
 */
export async function snapshotFolder(source: string, target: string): Promise<void> {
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
      await snapshotFolder(from, to);
    } else if (entry.isFile()) {
      await linkOrCopy(from, to);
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

async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
