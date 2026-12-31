import { randomBytes } from 'node:crypto';
import { open, rename } from 'node:fs/promises';
import path from 'node:path';

/**
 * Writes a file, or a directory's entries, through to the disk, so that it survives a power loss.
 * Linux syncs a read-only handle, of a file or of a directory. Windows, where only development
 * runs, refuses with EPERM, and there this does nothing.
 */
export async function syncToDisk(target: string): Promise<void> {
  const handle = await open(target, 'r');
  try {
    await handle.sync();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
  } finally {
    await handle.close();
  }
}

/**
 * Replaces FILE with TEXT, so that a power loss leaves either the old file or the new. A new file
 * gets MODE, less the umask; Windows, where only development runs, ignores it.
 */
export async function replaceFileDurably(file: string, text: string, mode = 0o666): Promise<void> {
  // Named *.tmp, as every file is while it is written, so that a backup leaves it out (§9).
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  const handle = await open(temporary, 'wx', mode);
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
  await syncToDisk(path.dirname(file));
}
