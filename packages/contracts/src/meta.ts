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
    // Fields added after the first release are optional, so that a newer app still reads an older
    // server, which sends none of them.
    latestAppVersionName: z
      .string()
      .optional()
      .describe('The version name of that APK, such as 1.4.0-canary.7; absent when it has none'),
    latestAppSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional()
      .describe(
        'The SHA-256 of that APK as 64 lowercase hex digits, to check a download over plain HTTP against this trusted answer; absent when it has none',
      ),
    caFingerprint: z
      .string()
      .optional()
      .describe(
        "The SHA-256 of the workshop CA certificate, as colon-separated hex pairs, as the bootstrap page shows it: a new PC's user checks the certificate that page offers over plain HTTP against this trusted answer before installing it. Absent until the server listens.",
      ),
  })
  .meta({ id: 'Meta' });

export type MetaResponse = z.infer<typeof metaResponse>;
