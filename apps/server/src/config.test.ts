import { describe, expect, it } from 'vitest';
import { serverConfigSchema } from './config.ts';

describe('serverConfigSchema', () => {
  it('defaults to ports 8443 and 8088', () => {
    const config = serverConfigSchema.parse({});

    expect([config.httpsPort, config.bootstrapPort]).toEqual([8443, 8088]);
  });

  it('takes a port below 1024, such as 443 and 80, which install.sh lets the service use (#70)', () => {
    const config = serverConfigSchema.parse({ httpsPort: 443, bootstrapPort: '80' });

    expect([config.httpsPort, config.bootstrapPort]).toEqual([443, 80]);
  });

  it('refuses what is no port', () => {
    for (const port of [0, -1, 65_536, 443.5, 'http']) {
      expect(serverConfigSchema.safeParse({ httpsPort: port }).success).toBe(false);
    }
  });
});
