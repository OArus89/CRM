import { isSetupCode, newSetupCode, type SetupCode } from '@motoservice/api';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { replaceFileDurably } from './host/index.ts';

/** The file in the data folder that holds the setup code until the setup is done. */
export const SETUP_CODE_FILE = 'setup-code';

/**
 * The setup code of a server whose setup is not done yet (architecture §6, First run): the one its
 * data folder keeps, or a new one, written before the server listens, so that install.sh can print
 * it once the server is ready, and restarts keep it. Only the service user can read the file. Once
 * the setup is done, the server has no code, and removes a file left behind.
 */
export async function prepareSetupCode(
  dataDir: string,
  open: boolean,
): Promise<SetupCode | undefined> {
  const file = path.join(dataDir, SETUP_CODE_FILE);
  const spend = () => rm(file, { force: true });
  if (!open) {
    await spend();
    return undefined;
  }
  let code: string | undefined;
  try {
    code = (await readFile(file, 'utf8')).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (code === undefined || !isSetupCode(code)) {
    code = newSetupCode();
    // Durably, so that the code install.sh printed survives a power loss.
    await replaceFileDurably(file, `${code}\n`, 0o600);
  }
  return { code, spend };
}
