import { PERMITTED_IP_RANGES } from '@motoservice/api';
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
});
