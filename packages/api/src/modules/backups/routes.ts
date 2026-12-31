import {
  backup,
  backupArchive,
  backupList,
  backupParams,
  errorResponse,
  restoreBackupRequest,
  restoreStarted,
  type BackupFailureReason,
} from '@motoservice/contracts';
import { ormOf, recordAudit, schema, transaction, type Sqlite } from '@motoservice/db';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { open, type FileHandle } from 'node:fs/promises';
import type { ApiContext, BackupService, RestoreResult } from '../../options.ts';
import { callerOf } from '../../platform/access.ts';
import type { Caller } from '../../platform/auth/caller.ts';
import { verifyPassword } from '../../platform/auth/secrets.ts';
import { GuessThrottle } from '../../platform/auth/throttle.ts';
import { ApiError } from '../../platform/errors.ts';

/** Wrong passwords a user, or a device, may give to confirm a restore before it must wait. */
const CONFIRMATION_LIMIT = 5;
const CONFIRMATION_WINDOW_MS = 15 * 60_000;

/**
 * Backups (architecture §15): the ones the server keeps, how the latest fared, one made on
 * demand, and a download. Only the owner holds backups.manage by default: a backup holds all of
 * the workshop's data and its CA key.
 */
export const backupsRoutes: FastifyPluginAsyncZod<ApiContext> = (app, { db, clock, backups }) => {
  const confirmations = new GuessThrottle(CONFIRMATION_LIMIT, CONFIRMATION_WINDOW_MS);
  const running = (): BackupService => {
    const service = backups();
    if (service === undefined) throw new ApiError('INTERNAL', 503, 'The server is still starting');
    return service;
  };

  app.route({
    method: 'GET',
    url: '/backups',
    config: { access: { requires: ['backups.manage'] } },
    schema: {
      operationId: 'listBackups',
      summary: 'The backups the server keeps, and how the latest one fared',
      description:
        "The server makes a backup every day from dailyHour on the workshop's clock, and keeps the newest of each of the last keptDaily days and keptWeekly weeks that have one. After a failure, lastFailure says why until a backup succeeds, and retryAt when the schedule tries again. lastRestore says what came of the latest restore.",
      tags: ['backups'],
      response: { 200: backupList, default: errorResponse },
    },
    handler: async () => {
      const service = running();
      const { lastFailure, retryAt, lastRestore } = service.status();
      return {
        backups: [...(await service.list())],
        lastFailure,
        retryAt,
        ...service.schedule,
        lastRestore: lastRestore === null ? null : restoreOf(lastRestore),
      };
    },
  });

  app.route({
    method: 'POST',
    url: '/backups',
    config: { access: { requires: ['backups.manage'] } },
    schema: {
      operationId: 'createBackup',
      summary: 'Makes a backup now',
      description:
        'Answers once the backup is made and has passed its check, after any backup under way; that can take minutes when there are many files. A failed one leaves nothing: BACKUP_NO_SPACE when the disk lacks room for it, BACKUP_CHECK_FAILED when it failed its check, BACKUP_FAILED otherwise.',
      tags: ['backups'],
      response: { 200: backup, default: errorResponse },
    },
    handler: async (request) => {
      const outcome = await running().create();
      switch (outcome.kind) {
        case 'made':
          audit(db, callerOf(request), clock(), 'backup.created', outcome.backup.name);
          return outcome.backup;
        case 'stopped':
          throw new ApiError('INTERNAL', 503, 'The server is stopping');
        case 'failed':
          request.log.warn(
            { err: outcome.error, reason: outcome.reason },
            'A backup made on demand failed',
          );
          throw failure(outcome.reason);
      }
    },
  });

  app.route({
    method: 'GET',
    url: '/backups/:name/download',
    // Without the HEAD route Fastify adds by itself, which would open and read the whole archive,
    // and record a download that never was.
    exposeHeadRoute: false,
    config: { access: { requires: ['backups.manage'] } },
    schema: {
      operationId: 'downloadBackup',
      summary: 'Downloads a backup',
      description:
        "The archive holds all of the workshop's data and its CA key, so each download is recorded in the audit log. A browser gets it as a file to save.",
      tags: ['backups'],
      params: backupParams,
      response: {
        200: {
          description: 'The backup archive',
          content: { 'application/gzip': { schema: backupArchive } },
        },
        default: errorResponse,
      },
    },
    handler: async (request, reply) => {
      const { name } = request.params;
      const file = await running().fileOf(name);
      // Opened first, so that pruning it meanwhile can't cut the download short.
      const handle = file === undefined ? undefined : await openIfThere(file);
      if (handle === undefined) throw new ApiError('NOT_FOUND', 404, 'No such backup');
      let size: number;
      try {
        ({ size } = await handle.stat());
        audit(db, callerOf(request), clock(), 'backup.downloaded', name);
      } catch (error) {
        await handle.close();
        throw error;
      }
      // The stream closes the file once it ends or fails. The schema describes the bytes it
      // sends, which the type provider takes for a string.
      const archive: unknown = handle.createReadStream();
      return reply
        .type('application/gzip')
        .header('content-length', size)
        .header('content-disposition', `attachment; filename="${name}"`)
        .header('cache-control', 'no-store')
        .send(archive as string);
    },
  });

  app.route({
    method: 'POST',
    url: '/backups/:name/restore',
    config: { access: { requires: ['backups.manage', 'backups.restore'] } },
    schema: {
      operationId: 'restoreBackup',
      summary: 'Restores a backup',
      description:
        "Replaces all of the workshop's data with the backup's. The caller confirms with their own password: WRONG_PASSWORD otherwise, and RATE_LIMITED after too many. The server unpacks and checks the backup first, which can take minutes for a large one: BACKUP_DAMAGED when it fails its check, BACKUP_BEFORE_SETUP for one made before the setup, which holds no workshop, and BACKUP_NO_SPACE when the disk has too little room to unpack it. Then it answers, restarts, and restores the backup before it serves again: whatever changed since the backup was made is lost, everyone signs in again, devices revoked and users deactivated since lose their access again, and the device that asked stays paired. GET /backups then says what came of it.",
      tags: ['backups'],
      params: backupParams,
      body: restoreBackupRequest,
      response: { 202: restoreStarted, default: errorResponse },
    },
    handler: async (request, reply) => {
      const service = running();
      const caller = callerOf(request);
      const { name } = request.params;
      const now = clock();
      const keys = [`user:${caller.user.id}`, `device:${caller.device.id}`];
      const wait = confirmations.blockedFor(keys, now);
      if (wait > 0) {
        void reply.header('retry-after', String(Math.ceil(wait / 1000)));
        throw new ApiError('RATE_LIMITED', 429, 'Too many wrong passwords; try again later');
      }
      // Counted as failed until it succeeds, so that attempts made at once count too.
      const attempt = confirmations.begin(keys, now);
      if (!(await passwordMatches(db, caller.user.id, request.body.password))) {
        throw new ApiError('WRONG_PASSWORD', 403, 'The password is wrong');
      }
      attempt.succeeded();

      const outcome = await service.requestRestore(name, {
        requestedBy: { userId: caller.user.id, deviceId: caller.device.id },
      });
      switch (outcome.kind) {
        case 'requested':
          // Asked for, the restore happens at the next start, whatever fails now: the server
          // restarts once the answer is out, or at once should the client have gone meanwhile,
          // and the answer says so.
          if (reply.raw.destroyed) service.restart();
          else reply.raw.once('close', () => service.restart());
          try {
            audit(db, caller, clock(), 'backup.restore_requested', name);
          } catch (error) {
            request.log.error({ err: error }, 'The audit log could not record a restore request');
          }
          return reply.code(202).send({ restarting: true });
        case 'not-found':
          throw new ApiError('NOT_FOUND', 404, 'No such backup');
        case 'damaged':
          throw new ApiError(
            'BACKUP_DAMAGED',
            422,
            "The backup failed its check, so it can't be restored",
          );
        case 'before-setup':
          throw new ApiError(
            'BACKUP_BEFORE_SETUP',
            422,
            'The backup was made before the setup and holds no workshop, so it is not restored',
          );
        case 'no-space':
          throw new ApiError(
            'BACKUP_NO_SPACE',
            507,
            'There is too little free disk space to unpack the backup',
          );
        case 'pending':
          throw new ApiError('CONFLICT', 409, 'A restore is already under way');
        case 'stopped':
          throw new ApiError('INTERNAL', 503, 'The server is stopping');
        case 'failed':
          request.log.error({ err: outcome.error }, 'A restore could not be asked for');
          throw new ApiError('INTERNAL', 500, 'The restore could not be asked for');
      }
    },
  });

  return Promise.resolve();
};

/** The latest restore, as a client sees it. */
function restoreOf(result: RestoreResult) {
  return {
    at: result.at,
    backupName: result.backup,
    backupCreatedAt: result.backupCreatedAt,
    outcome: result.outcome,
    reason: result.reason,
  };
}

/** Whether PASSWORD is the user's own. */
async function passwordMatches(db: Sqlite, userId: string, password: string): Promise<boolean> {
  const user = ormOf(db)
    .select({ passwordHash: schema.users.passwordHash })
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .get();
  return user !== undefined && (await verifyPassword(password, user.passwordHash));
}

/** Records in the audit log that CALLER made, downloaded or asked to restore the backup NAME. */
function audit(db: Sqlite, caller: Caller, now: number, action: string, name: string): void {
  transaction(db, () => {
    recordAudit(db, {
      workshopId: caller.workshopId,
      at: now,
      actorId: caller.user.id,
      deviceId: caller.device.id,
      action,
      entityType: 'backup',
      entityId: name,
    });
  });
}

function failure(reason: BackupFailureReason): ApiError {
  switch (reason) {
    case 'no-space':
      return new ApiError(
        'BACKUP_NO_SPACE',
        507,
        'There is too little free disk space for a backup',
      );
    case 'check-failed':
      return new ApiError('BACKUP_CHECK_FAILED', 500, 'The backup failed its check');
    case 'failed':
      return new ApiError('BACKUP_FAILED', 500, 'The backup failed');
  }
}

async function openIfThere(file: string): Promise<FileHandle | undefined> {
  try {
    return await open(file, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
