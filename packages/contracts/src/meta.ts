import { z } from 'zod';

/** The REST API major version, served under `/api/v1`. */
export const API_VERSION = 1 as const;

/**
 * The oldest Android app this server works with: below it, the app blocks work until it is
 * updated (architecture §8, Clients). `/api/v1` only grows, so this rarely changes.
 */
export const MIN_APP_VERSION_CODE = 1;

export const metaResponse = z
  .object({
    serverVersion: z
      .string()
      .describe('The server release, such as 1.4.0 or 1.4.0-canary.7; 0.0.0-dev in development'),
    apiVersion: z.literal(API_VERSION).describe('The REST API major version'),
    minAppVersionCode: z
      .int()
      .positive()
      .describe('Android apps with a lower version code must update before they can work'),
    latestAppVersionCode: z
      .int()
      .positive()
      .nullable()
      .describe('The version code of the APK this server offers; null when it has none'),
  })
  .meta({ id: 'Meta' });

export type MetaResponse = z.infer<typeof metaResponse>;
