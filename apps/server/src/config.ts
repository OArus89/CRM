import { z } from 'zod';

// Ports of 1024 and above, so the service never needs root (architecture §6).
const port = z.coerce.number().int().min(1024).max(65_535);

/**
 * The server settings: environment variables in development, /etc/motoservice/config.json when
 * installed. Unknown keys are dropped, so an older version still starts with a newer config.
 */
export const serverConfigSchema = z.object({
  httpsPort: port.default(8443),
  bootstrapPort: port.default(8088),
  /** One LAN address to listen on, such as 192.168.1.236; every interface when absent. */
  listen: z.union([z.ipv4(), z.ipv6()]).optional(),
  /** The update channel (release-process §3), read by the updater. */
  channel: z.enum(['canary', 'stable']).default('stable'),
});

export type ServerConfig = z.output<typeof serverConfigSchema>;
