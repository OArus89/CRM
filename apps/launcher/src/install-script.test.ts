import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_READY_TIMEOUT_MS, START_ATTEMPTS, STOP_GRACE_MS } from './launcher.ts';

const INSTALL_SCRIPT = path.resolve(import.meta.dirname, '../../../packaging/linux/install.sh');

describe('packaging/linux/install.sh', () => {
  it('waits as long as the launcher may take to decide', async () => {
    const script = await readFile(INSTALL_SCRIPT, 'utf8');
    const constant = (name: string) =>
      new RegExp(`^readonly ${name}=(\\d+)$`, 'm').exec(script)?.[1];

    expect(constant('LAUNCHER_ATTEMPTS')).toBe(String(START_ATTEMPTS));
    expect(constant('DEFAULT_READY_TIMEOUT_MS')).toBe(String(DEFAULT_READY_TIMEOUT_MS));
    expect(constant('LAUNCHER_STOP_GRACE_MS')).toBe(String(STOP_GRACE_MS));
  });
});
