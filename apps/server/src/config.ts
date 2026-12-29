import { z } from 'zod';

// Ports of 1024 and above, so the service never needs root (architecture §6).
const port = z.coerce.number().int().min(1024).max(65_535);

export const serverConfigSchema = z.object({
  httpsPort: port.default(8443),
  bootstrapPort: port.default(8088),
  /** One LAN address to listen on, such as 192.168.1.236; every interface when absent. */
  listen: z.union([z.ipv4(), z.ipv6()]).optional(),
});

export type ServerConfig = z.output<typeof serverConfigSchema>;
