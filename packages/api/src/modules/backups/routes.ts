import {
  backup,
  backupArchive,
  backupList,
  backupParams,
  errorResponse,
  type BackupFailureReason,
} from '@motoservice/contracts';
import { recordAudit, transaction, type Sqlite } from '@motoservice/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { open, type FileHandle } from 'node:fs/promises';
import type { ApiContext, BackupService } from '../../options.ts';
import { callerOf } from '../../platform/access.ts';
import type { Caller } from '../../platform/auth/caller.ts';
import { ApiError } from '../../platform/errors.ts';

/**
 * Backups (architecture §15): the ones the server keeps, how the latest fared, one made on
 * demand, and a download. Only the owner holds backups.manage by default: a backup holds all of
 * the workshop's data and its CA key.
 */
export const backupsRoutes: FastifyPluginAsyncZod<ApiContext> = (app, { db, clock, backups }) => {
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
        "The server makes a backup every day from dailyHour on the workshop's clock, and keeps the newest of each of the last keptDaily days and keptWeekly weeks that have one. After a failure, lastFailure says why until a backup succeeds, and retryAt when the schedule tries again.",
      tags: ['backups'],
      response: { 200: backupList, default: errorResponse },
    },
    handler: async () => {
      const service = running();
      const { lastFailure, retryAt } = service.status();
      return { backups: [...(await service.list())], lastFailure, retryAt, ...service.schedule };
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

  return Promise.resolve();
};

/** Records in the audit log that CALLER made or downloaded the backup NAME. */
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
