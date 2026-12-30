import { open } from 'node:fs/promises';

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
