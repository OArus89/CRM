import { z } from 'zod';
import {
  DEVICE_NAME_MAX_LENGTH,
  LOGIN_MAX_LENGTH,
  NAME_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '@motoservice/domain';
import { session } from './auth.ts';
import { backup, backupParams, backupRestore } from './backups.ts';

export const setupState = z
  .object({
    needed: z
      .boolean()
      .describe(
        'Whether the server still waits to be set up. Until it is, nobody can sign in, and the first PC sets it up with the setup code.',
      ),
    safeMode: z
      .boolean()
      .describe(
        "Whether the server runs in safe mode: it found its database damaged as it started, so it serves none of the workshop's data and offers only to restore a backup (POST /setup/restore). It then waits to be set up as well, but refuses a setup.",
      ),
  })
  .meta({ id: 'SetupState' });

export const setupRequest = z
  .object({
    code: z
      .string()
      .min(1)
      .max(64)
      .describe(
        'The setup code, such as 7KQ4-M2XD-9H3B, in any case and with or without its hyphens',
      ),
    workshop: z.object({
      name: z.string().trim().min(1).max(NAME_MAX_LENGTH),
      timezone: z
        .string()
        .min(1)
        .max(64)
        .describe('An IANA time zone, such as Europe/Moscow: the workshop shows its times in it'),
    }),
    owner: z.object({
      displayName: z
        .string()
        .trim()
        .min(1)
        .max(NAME_MAX_LENGTH)
        .describe('How the CRM names the owner'),
      login: z
        .string()
        .min(1)
        .max(LOGIN_MAX_LENGTH)
        .describe(
          'Letters of any script, digits, and . _ - @. The server keeps it in lowercase, and signing in ignores case.',
        ),
      password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
    }),
    device: z
      .object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(DEVICE_NAME_MAX_LENGTH)
          .describe('A name for the PC that sets the server up, which becomes its first device'),
      })
      // Named, since Device is the paired device a client lists (devices.ts).
      .meta({ id: 'SetupDevice' }),
  })
  .meta({ id: 'SetupRequest' });

export const setupBackups = z
  .object({
    backups: z
      .array(backup)
      .describe("The backups in the server's backups folder, the newest first"),
    lastRestore: backupRestore
      .nullable()
      .describe('The latest restore, which the server carried out as it started; null if none'),
  })
  .meta({ id: 'SetupBackups' });

export const setupRestoreRequest = z
  .object({
    code: setupRequest.shape.code,
    backup: backupParams.shape.name,
    device: z
      .object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(DEVICE_NAME_MAX_LENGTH)
          .describe(
            'A name for the PC that asks for the restore: the restored data pairs it as a new device',
          ),
      })
      // Named, since Device is the paired device a client lists (devices.ts).
      .meta({ id: 'SetupRestoreDevice' }),
  })
  .meta({ id: 'SetupRestoreRequest' });

/**
 * The header that carries the setup code in a request whose body is a file: POST /setup/backups.
 * Never in the URL, which logs and the browser's history keep.
 */
export const SETUP_CODE_HEADER = 'x-motoservice-setup-code';

export const setupUploadHeaders = z.looseObject({
  [SETUP_CODE_HEADER]: setupRequest.shape.code,
});

export const uploadedBackup = z
  .object({
    backup: backup.describe(
      'The backup the server took in, which GET /setup/backups now lists, under the name the server that made it gave it',
    ),
  })
  .meta({ id: 'UploadedBackup' });

export const setupResult = session
  .extend({
    recoveryCode: z
      .string()
      .describe(
        "The owner's recovery code, such as 7KQ4-M2XD-9H3B-0PWE-5RNA: shown this once and never again, for the owner to keep in case the password is lost. The server keeps only its hash.",
      ),
  })
  .meta({ id: 'SetupResult' });

export type SetupState = z.infer<typeof setupState>;
export type SetupRequest = z.infer<typeof setupRequest>;
export type SetupResult = z.infer<typeof setupResult>;
export type SetupBackups = z.infer<typeof setupBackups>;
export type SetupRestoreRequest = z.infer<typeof setupRestoreRequest>;
export type UploadedBackup = z.infer<typeof uploadedBackup>;
