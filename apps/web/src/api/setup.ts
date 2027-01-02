import type {
  SetupFinishRequest,
  SetupRestoreRequest,
  UploadedBackup,
} from '@motoservice/contracts';
import type { paths } from '@motoservice/contracts/openapi-types';
import { queryOptions } from '@tanstack/react-query';
import { api, call, isTransient, refusalOf, ServerUnreachableError, untimedApi } from './client.ts';

/** What the setup's queries are kept under: the state, and the backups listed with it. */
export const SETUP_KEY = ['setup'] as const;

/**
 * GET /api/v1/setup: whether the server still waits for its setup, or runs in safe mode
 * (architecture §6, §15).
 */
export const setupQuery = queryOptions({
  queryKey: SETUP_KEY,
  queryFn: ({ signal }) => call(() => api.GET('/api/v1/setup', { signal })),
  refetchInterval: (query) => (isTransient(query.state.error) ? 5_000 : false),
});

/**
 * POST /api/v1/setup/finish: the owner a new server made chooses a password, and names the
 * workshop; the session goes on, and answers as it is now.
 */
export function finishSetup(body: SetupFinishRequest) {
  return call(() => api.POST('/api/v1/setup/finish', { body }));
}

/** GET /api/v1/setup, once, outside the query cache. */
export function setupStateNow() {
  return call(() => api.GET('/api/v1/setup'));
}

/**
 * GET /api/v1/setup/backups: the backups a server that waits for its setup, or runs in safe mode,
 * can restore, and how the latest restore fared (architecture §15).
 */
export const setupBackupsQuery = queryOptions({
  queryKey: ['setup', 'backups'],
  queryFn: ({ signal }) => setupBackupsList(signal),
});

/** GET /api/v1/setup/backups, once: as setupBackupsQuery, outside the query cache. */
export function setupBackupsList(signal?: AbortSignal) {
  return call(() => api.GET('/api/v1/setup/backups', { signal }));
}

type BackupUpload = paths['/api/v1/setup/backups']['post'];

/**
 * POST /api/v1/setup/backups: uploads the backup FILE, for a restore in place of the setup or in
 * safe mode (architecture §15), as the owner signed in as admin. The server answers once it has
 * checked the file, and lists it from then on. ON_SENT hears how many bytes of it are sent:
 * through XMLHttpRequest, which tells, as fetch doesn't. It fails as `call` does, but has no
 * timeout, since a big file takes long to send and check.
 */
export function uploadBackupAtSetup(
  file: File,
  onSent: (bytes: number) => void,
): Promise<UploadedBackup> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', '/api/v1/setup/backups');
    request.responseType = 'json';
    request.setRequestHeader('content-type', 'application/gzip');
    request.upload.addEventListener('progress', (event) => {
      onSent(event.loaded);
    });
    request.addEventListener('load', () => {
      const body: unknown = request.response;
      if (request.status === 201 && typeof body === 'object' && body !== null) {
        resolve(body as BackupUpload['responses'][201]['content']['application/json']);
      } else {
        reject(refusalOf(request.status, body, request.getResponseHeader('retry-after')));
      }
    });
    request.addEventListener('error', () => {
      reject(new ServerUnreachableError());
    });
    request.send(file);
  });
}

/**
 * POST /api/v1/setup/restore: as the owner signed in as admin, asks the server to restore a backup
 * in place of its setup, or in safe mode. The browser gets a device cookie, which the restored data
 * pairs; once the server has checked the backup, it answers, then restarts and restores it. The
 * check takes as long as the backup is big: the call has no timeout.
 */
export function restoreAtSetup(body: SetupRestoreRequest) {
  return call(() => untimedApi.POST('/api/v1/setup/restore', { body }));
}
