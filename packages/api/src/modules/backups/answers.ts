import type { FastifyBaseLogger } from 'fastify';
import type { RestoreRequestOutcome, RestoreResult } from '../../options.ts';
import { ApiError } from '../../platform/errors.ts';

/** The latest restore, as a client sees it. */
export function restoreOf(result: RestoreResult) {
  return {
    at: result.at,
    backupName: result.backup,
    backupCreatedAt: result.backupCreatedAt,
    outcome: result.outcome,
    reason: result.reason,
  };
}

/**
 * Why a restore asked for (BackupService.requestRestore) was turned away, as the API answers it,
 * whether a signed-in user asked or a PC with the setup code. What failed on the server goes to LOG.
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
    case 'no-space':
      return new ApiError(
        'BACKUP_NO_SPACE',
        507,
        'There is too little free disk space to unpack the backup',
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
