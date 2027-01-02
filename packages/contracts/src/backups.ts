import { PASSWORD_READ_MAX_LENGTH } from '@motoservice/domain';
import { z } from 'zod';

/**
 * Why a backup failed, as the server says today: too little disk space, a failed check, or
 * anything else. A client treats a reason it doesn't know like `failed`.
 */
export const BACKUP_FAILURE_REASONS = ['no-space', 'check-failed', 'failed'] as const;

export type BackupFailureReason = (typeof BACKUP_FAILURE_REASONS)[number];

export const backup = z
  .object({
    name: z
      .string()
      .describe(
        'Its file name, which names it in a download, such as motoservice-2026-12-31T00-00-00.000Z.tar.gz',
      ),
    createdAt: z.number().int().describe('When it was made, in epoch milliseconds'),
    size: z.number().int().describe('Its size in bytes'),
  })
  .meta({ id: 'Backup' });

export type Backup = z.infer<typeof backup>;

export const backupFailure = z
  .object({
    at: z.number().int().describe('When it failed, in epoch milliseconds'),
    reason: z
      .string()
      .describe(
        `Why: ${BACKUP_FAILURE_REASONS.join(', ')}. A client treats a reason it doesn't know like failed`,
      ),
  })
  .meta({ id: 'BackupFailure' });

/**
 * What came of a restore, as the server says today: the backup restored, or the restore failed
 * and nothing changed. A client treats an outcome it doesn't know like `failed`.
 */
export const RESTORE_OUTCOMES = ['restored', 'failed'] as const;

/**
 * What a restore did with what the staff changed since the backup was made, their passwords,
 * logins and permission sets (docs/modules/users.md, Restores and going back), as the server says
 * today: carried it over; carried nothing over, as the database it replaced couldn't be read or was
 * another workshop's, so that the backup's stand; or carried it over but kept the backup's owners
 * active, with the owner preset, as no owner would otherwise have been left. A client says nothing
 * of one it doesn't know.
 */
export const RESTORE_CARRY_OVERS = ['carried-over', 'not-carried-over', 'owners-kept'] as const;

export type RestoreCarryOver = (typeof RESTORE_CARRY_OVERS)[number];

export const backupRestore = z
  .object({
    at: z.number().int().describe('When the restore finished or failed, in epoch milliseconds'),
    backupName: z.string().describe("The backup's name, as the list gave it"),
    backupCreatedAt: z
      .number()
      .int()
      .nullable()
      .describe(
        'When the backup was made, in epoch milliseconds, as its name says: the list may no longer hold it',
      ),
    outcome: z
      .string()
      .describe(
        `${RESTORE_OUTCOMES.join(' or ')}. A client treats an outcome it doesn't know like failed`,
      ),
    reason: z
      .string()
      .nullable()
      .describe(
        "Why it failed: failed, whose details are in the server's log; null once restored. A backup that fails its check is refused as the restore is asked for, so it never gets here. A client treats a reason it doesn't know like failed",
      ),
    carryOver: z
      .string()
      .nullable()
      // Added after the first release, so optional: a newer client still reads an older server's
      // answer, which has none.
      .optional()
      .describe(
        `What became of what the staff changed since the backup was made, their passwords, logins and permission sets: ${RESTORE_CARRY_OVERS.join(', ')}. carried-over: it carried over. not-carried-over: nothing did, as the database the restore replaced couldn't be read, as in safe mode, or was another workshop's, so the backup's passwords and sets stand. owners-kept: it carried over, but the backup's owners stayed active, with the owner preset, since no owner would otherwise have been left. Null for a restore that failed, or that an older release carried out; older servers send none. A client says nothing of a value it doesn't know`,
      ),
  })
  .meta({ id: 'BackupRestore' });
export type BackupRestore = z.infer<typeof backupRestore>;

export const backupList = z
  .object({
    backups: z.array(backup).describe('The backups the server keeps, the newest first'),
    lastFailure: backupFailure
      .nullable()
      .describe('The latest backup that failed, while none has succeeded since; null otherwise'),
    retryAt: z
      .number()
      .int()
      .nullable()
      .describe(
        'When the schedule tries again after its backup failed, in epoch milliseconds; null while no failure holds it back',
      ),
    dailyHour: z
      .number()
      .int()
      .describe("The hour, on the workshop's clock, from which each day's backup is due"),
    keptDaily: z
      .number()
      .int()
      .describe('How many of the last days that have a backup keep their newest one'),
    keptWeekly: z
      .number()
      .int()
      .describe('How many of the last weeks that have a backup keep their newest one'),
    lastRestore: backupRestore
      .nullable()
      .describe('The latest restore, which the server carried out as it started; null if none'),
  })
  .meta({ id: 'BackupList' });

export type BackupList = z.infer<typeof backupList>;

export const backupParams = z.object({
  name: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[\w.-]+$/)
    .describe("The backup's name, as the list gives it"),
});

export const restoreBackupRequest = z
  .object({
    // As signing in: any password an account may have, whatever the rule for new ones becomes.
    password: z
      .string()
      .min(1)
      .max(PASSWORD_READ_MAX_LENGTH)
      .describe("The caller's own password, which confirms that all data since the backup goes"),
  })
  .meta({ id: 'RestoreBackupRequest' });

export const restoreStarted = z
  .object({
    restarting: z
      .literal(true)
      .describe(
        'The server restarts now, and restores the backup before it serves again. Everyone then signs in again',
      ),
  })
  .meta({ id: 'RestoreStarted' });

/** What a download sends: the archive itself. */
export const backupArchive = z.string().meta({
  format: 'binary',
  description:
    "The backup archive, a gzipped tar file. It holds all of the workshop's data and its CA key.",
});
