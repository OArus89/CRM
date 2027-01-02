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
        'Whether the server still waits for its owner to finish the setup. A new server sets itself up at its first start, with the owner admin, whose password is admin. Until that owner chooses another (POST /setup/finish), signing in as admin / admin is how to reach it. Once finished, the setup stays done, whatever passwords are temporary since.',
      ),
    safeMode: z
      .boolean()
      .describe(
        "Whether the server runs in safe mode: it found its database damaged as it started, so it serves none of the workshop's data and offers only to restore a backup (POST /setup/restore), which a PC signed in as admin / admin asks for. It then waits to be set up as well, but refuses to finish a setup.",
      ),
  })
  .meta({ id: 'SetupState' });

/** The setup's fields, which finishing it (POST /setup/finish) and the old POST /setup share. */
const setupWorkshop = z.object({
  name: z.string().trim().min(1).max(NAME_MAX_LENGTH),
  timezone: z
    .string()
    .min(1)
    .max(64)
    .describe('An IANA time zone, such as Europe/Moscow: the workshop shows its times in it'),
});

const setupOwner = z.object({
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
});

export const setupFinishRequest = z
  .object({
    workshop: setupWorkshop,
    owner: setupOwner.describe(
      'The owner who finishes the setup: the new password, in place of the default one, and the name and login they keep',
    ),
  })
  .meta({ id: 'SetupFinishRequest' });

export const setupRequest = z
  .object({
    code: z
      .string()
      .min(1)
      .max(64)
      .describe(
        'The setup code, such as 7KQ4-M2XD-9H3B. Servers no longer make one: this request is always refused.',
      ),
    workshop: setupWorkshop,
    owner: setupOwner,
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
    code: z
      .string()
      .max(64)
      .optional()
      .describe('The setup code, which servers no longer make: ignored, if sent'),
    backup: backupParams.shape.name,
    device: z
      .object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(DEVICE_NAME_MAX_LENGTH)
          .describe(
            'A name for the PC that asks for the restore: the restored data pairs it as a new device. Without a device, the server names the PC from its browser and system, such as Chrome · Windows.',
          ),
      })
      // Named, since Device is the paired device a client lists (devices.ts). Described at its
      // name alone: a description here would wrap the reference in allOf, which oasdiff reads as
      // a change to the request.
      .meta({ id: 'SetupRestoreDevice' })
      .optional(),
  })
  .meta({ id: 'SetupRestoreRequest' });

/**
 * The header that carried the setup code in a request whose body is a file: POST /setup/backups.
 * Servers no longer make a setup code, and ignore the header.
 */
export const SETUP_CODE_HEADER = 'x-motoservice-setup-code';

export const setupUploadHeaders = z.looseObject({
  [SETUP_CODE_HEADER]: z
    .string()
    .max(64)
    .optional()
    .describe('The setup code, which servers no longer make: ignored, if sent'),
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
        "The owner's recovery code, such as 7KQ4-M2XD-9H3B-0PWE-5RNA. Servers no longer set up with POST /setup, so no answer carries one.",
      ),
  })
  .meta({ id: 'SetupResult' });

export type SetupState = z.infer<typeof setupState>;
export type SetupRequest = z.infer<typeof setupRequest>;
export type SetupFinishRequest = z.infer<typeof setupFinishRequest>;
export type SetupResult = z.infer<typeof setupResult>;
export type SetupBackups = z.infer<typeof setupBackups>;
export type SetupRestoreRequest = z.infer<typeof setupRestoreRequest>;
export type UploadedBackup = z.infer<typeof uploadedBackup>;
