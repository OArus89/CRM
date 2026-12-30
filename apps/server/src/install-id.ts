import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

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
  const id = randomUUID();
  await writeFile(`${file}.new`, `${id}\n`);
  await rename(`${file}.new`, file);
  return id;
}
