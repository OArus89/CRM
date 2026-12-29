import type { ServerConfig } from '../config.ts';

/** Where this process keeps its data and how it is configured: the only OS-specific choices. */
export type HostProfile = {
  readonly name: 'development';
  /** The database, attachments, TLS material and backups. */
  readonly dataDir: string;
  readonly config: ServerConfig;
};
