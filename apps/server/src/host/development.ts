import path from 'node:path';
import { serverConfigSchema } from '../config.ts';
import type { HostProfile } from './profile.ts';

/**
 * `pnpm dev` on Windows or Linux: data in `.data/` under the working directory, the web client
 * from `apps/web/dist` (`pnpm build`), and settings from MOTOSERVICE_HTTPS_PORT,
 * MOTOSERVICE_BOOTSTRAP_PORT, MOTOSERVICE_LISTEN, MOTOSERVICE_DATA_DIR and MOTOSERVICE_WEB_DIR.
 */
export function developmentProfile(env: NodeJS.ProcessEnv = process.env): HostProfile {
  const value = (name: string): string | undefined => env[name] || undefined;
  return {
    name: 'development',
    dataDir: path.resolve(value('MOTOSERVICE_DATA_DIR') ?? '.data'),
    webDir: path.resolve(
      value('MOTOSERVICE_WEB_DIR') ?? path.join(import.meta.dirname, '../../../web/dist'),
    ),
    config: serverConfigSchema.parse({
      httpsPort: value('MOTOSERVICE_HTTPS_PORT'),
      bootstrapPort: value('MOTOSERVICE_BOOTSTRAP_PORT'),
      listen: value('MOTOSERVICE_LISTEN'),
    }),
  };
}
