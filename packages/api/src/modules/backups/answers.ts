import type { FastifyBaseLogger } from 'fastify';
import type { ReceiveOutcome, RestoreRequestOutcome, RestoreResult } from '../../options.ts';
import { ApiError } from '../../platform/errors.ts';

/** The latest restore, as a client sees it. */
export function restoreOf(result: RestoreResult) {
  return {
    at: result.at,
    backupName: result.backup,
    backupCreatedAt: result.backupCreatedAt,
    outcome: result.outcome,
    reason: result.reason,
    carryOver: result.carryOver,
  };
}

/**
 * Why a restore asked for (BackupService.requestRestore) was turned away, as the API answers it,
 * whether a user asked from the backups screen or the owner a new server made, in place of the setup
 * or in safe mode. What failed on the server goes to LOG.
 */
export function restoreRefusal(
  outcome: Exclude<RestoreRequestOutcome, { kind: 'requested' }>,
  log: FastifyBaseLogger,
): ApiError {
  switch (outcome.kind) {
    case 'not-found':
      return new ApiError('NOT_FOUND', 404, 'No such backup');
    case 'damaged':
      return new ApiError(
        'BACKUP_DAMAGED',
        422,
        "The backup failed its check, so it can't be restored",
      );
    case 'before-setup':
      return new ApiError(
        'BACKUP_BEFORE_SETUP',
        422,
        'The backup was made before the setup and holds no workshop, so it is not restored',
      );
    case 'too-new':
      return tooNew();
    case 'no-space':
      return new ApiError(
        'BACKUP_NO_SPACE',
        507,
        'There is too little free disk space to unpack the backup',
      );
    case 'leaves-no-owner':
      return new ApiError(
        'RESTORE_LEAVES_NO_OWNER',
        409,
        'Once what changed since carried over, the backup would leave no active user with the owner preset, as every owner it knows has been deactivated or lost the preset since: nothing changed, and a newer backup may do',
      );
    case 'pending':
      return new ApiError('CONFLICT', 409, 'A restore is already under way');
    case 'stopped':
      return new ApiError('INTERNAL', 503, 'The server is stopping');
    case 'failed':
      log.error({ err: outcome.error }, 'A restore could not be asked for');
      return new ApiError('INTERNAL', 500, 'The restore could not be asked for');
  }
}

/** A backup made by a newer version of the server, whose database this one can't open. */
function tooNew(): ApiError {
  return new ApiError(
    'BACKUP_TOO_NEW',
    422,
    'A newer version of the server made the backup, and this one cannot open its database: update the server first',
  );
}

/**
 * Why a backup sent to the server (BackupService.receive) was not taken in, as the API answers it.
 * What failed on the server goes to LOG.
 */
export function receiveRefusal(
  outcome: Exclude<ReceiveOutcome, { kind: 'received' }>,
  log: FastifyBaseLogger,
): ApiError {
  switch (outcome.kind) {
    case 'damaged':
      return new ApiError(
        'BACKUP_DAMAGED',
        422,
        "The file failed its check, as a restore checks a backup: it is damaged, or it isn't a backup",
      );
    case 'before-setup':
      return new ApiError(
        'BACKUP_BEFORE_SETUP',
        422,
        'The backup was made before the setup and holds no workshop, so no restore would take it',
      );
    case 'too-new':
      return tooNew();
    case 'no-space':
      return new ApiError(
        'BACKUP_NO_SPACE',
        507,
        'There is too little free disk space to take the backup in and check it',
      );
    case 'exists':
      return new ApiError(
        'BACKUP_EXISTS',
        409,
        'The server has another backup made at the same time, which passes its check',
      );
    case 'incomplete':
      return new ApiError('BAD_REQUEST', 400, 'The file broke off before all of it arrived');
    case 'pending':
      return new ApiError('CONFLICT', 409, 'A restore is under way');
    case 'stopped':
      return new ApiError('INTERNAL', 503, 'The server is stopping');
    case 'failed':
      log.error({ err: outcome.error }, 'A backup sent to the server could not be taken in');
      return new ApiError('INTERNAL', 500, 'The backup could not be taken in');
  }
}
