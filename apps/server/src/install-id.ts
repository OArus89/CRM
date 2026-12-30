import { randomUUID } from 'node:crypto';
import { open, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { syncToDisk } from './host/index.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * This installation's ID, made the first time it is asked for, on the customer's machine and never
 * in the production image (architecture §6): it picks the rollout bucket.
 */
export async function installId(dataDir: string): Promise<string> {
  const file = path.join(dataDir, 'install-id');
  try {
    const id = (await readFile(file, 'utf8')).trim();
    if (UUID.test(id)) return id;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // Durably, so that a power loss can't lose it and move the server to another rollout bucket.
  const id = randomUUID();
  const handle = await open(`${file}.new`, 'w');
  try {
    await handle.writeFile(`${id}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(`${file}.new`, file);
  await syncToDisk(dataDir);
  return id;
}
