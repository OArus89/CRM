import type { SetupRequest, SetupRestoreRequest, UploadedBackup } from '@motoservice/contracts';
import type { paths } from '@motoservice/contracts/openapi-types';
import { queryOptions } from '@tanstack/react-query';
import { api, call, isTransient, refusalOf, ServerUnreachableError } from './client.ts';

/** GET /api/v1/setup: whether the server still waits for its setup (architecture §6). */
export const setupQuery = queryOptions({
  queryKey: ['setup'],
  queryFn: ({ signal }) => call(() => api.GET('/api/v1/setup', { signal })),
  refetchInterval: (query) => (isTransient(query.state.error) ? 5_000 : false),
});

/** POST /api/v1/setup: the browser gets the device and session cookies. */
export function setUp(body: SetupRequest) {
  return call(() => api.POST('/api/v1/setup', { body }));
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

/** The header that carries the setup code of an upload, as the API names it. */
const SETUP_CODE_HEADER: keyof BackupUpload['parameters']['header'] = 'x-motoservice-setup-code';

/**
 * POST /api/v1/setup/backups: uploads the backup FILE with the setup code CODE, for a restore in
 * place of the setup or in safe mode (architecture §15). The server answers once it has checked
 * the file, and lists it from then on. ON_SENT hears how many bytes of it are sent: through
 * XMLHttpRequest, which tells, as fetch doesn't. It fails as `call` does.
 */
export function uploadBackupAtSetup(
  file: File,
  code: string,
  onSent: (bytes: number) => void,
): Promise<UploadedBackup> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', '/api/v1/setup/backups');
    request.responseType = 'json';
    request.setRequestHeader('content-type', 'application/gzip');
    request.setRequestHeader(SETUP_CODE_HEADER, code);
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
 * POST /api/v1/setup/restore: with the setup code, asks the server to restore a backup in place of
 * its setup. The browser gets a device cookie, which the restored data pairs; once the server has
 * checked the backup, it answers, then restarts and restores it.
 */
export function restoreAtSetup(body: SetupRestoreRequest) {
  return call(() => api.POST('/api/v1/setup/restore', { body }));
}
