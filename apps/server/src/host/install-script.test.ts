import { PERMITTED_IP_RANGES } from '@motoservice/api';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const INSTALL_SCRIPT = path.resolve(import.meta.dirname, '../../../../packaging/linux/install.sh');

describe('packaging/linux/install.sh', () => {
  it('accepts as a listen address only what the workshop certificate can cover', async () => {
    const script = await readFile(INSTALL_SCRIPT, 'utf8');
    const ranges = /^readonly PRIVATE_RANGES='([^']*)'$/m.exec(script)?.[1];

    expect(ranges?.split(' ')).toEqual([...PERMITTED_IP_RANGES]);
  });

  // Runs the script's own comparison, with the Node it ships, on pairs of versions.
  it.each([
    ['1.0.0', '1.0.0', 0],
    ['1.0.0', '1.0.1', -1],
    ['1.1.0', '1.0.9', 1],
    ['2.0.0', '10.0.0', -1],
    ['1.0.0-canary.2', '1.0.0', -1],
    ['1.0.0', '1.0.0-canary.2', 1],
    ['0.1.0-canary.1', '0.1.0-canary.2', -1],
    ['0.1.0-canary.10', '0.1.0-canary.9', 1],
    ['0.0.0-dev', '0.1.0-canary.1', -1],
    ['1.0.0-alpha', '1.0.0-alpha.1', -1],
    ['1.0.0-1', '1.0.0-alpha', -1],
    ['1.0.0-beta', '1.0.0-alpha', 1],
  ])('compares %s with %s as %i, by SemVer precedence', async (a, b, order) => {
    const script = await readFile(INSTALL_SCRIPT, 'utf8');
    const code = /^compare_versions\(\) \{\n {2}js '\n([\s\S]*?)\n' "\$1" "\$2"\n\}$/m.exec(
      script,
    )?.[1];
    if (code === undefined) throw new Error('compare_versions not found in install.sh');

    const output = execFileSync(process.execPath, ['--input-type=module', '-e', code, '--', a, b], {
      encoding: 'utf8',
    });
    expect(Number(output.trim())).toBe(order);
  });
});
