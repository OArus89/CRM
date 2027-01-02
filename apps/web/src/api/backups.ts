import { queryOptions } from '@tanstack/react-query';
import { api, call, untimedApi } from './client.ts';

export const BACKUPS_KEY = ['backups'] as const;

/** GET /api/v1/backups: the backups the server keeps, and how the latest fared (architecture §15). */
export const backupsQuery = queryOptions({
  queryKey: BACKUPS_KEY,
  queryFn: ({ signal }) => backupsList(signal),
});

/** GET /api/v1/backups, once: as backupsQuery, outside the query cache. */
export function backupsList(signal?: AbortSignal) {
  return call(() => api.GET('/api/v1/backups', { signal }));
}

/**
 * POST /api/v1/backups: makes a backup now. It answers once the backup has passed its check, which
 * takes as long as the data is big: the call has no timeout.
 */
export function createBackup() {
  return call(() => untimedApi.POST('/api/v1/backups'));
}

/**
 * POST /api/v1/backups/{name}/restore: asks the server to restore the backup NAME, confirmed with
 * the user's PASSWORD. Once the server has checked the backup, it answers, then restarts and
 * restores it before it serves again (architecture §15). The check takes as long as the backup is
 * big: the call has no timeout.
 */
export function restoreBackup({ name, password }: { name: string; password: string }) {
  return call(() =>
    untimedApi.POST('/api/v1/backups/{name}/restore', {
      params: { path: { name } },
      body: { password },
    }),
  );
}

/**
 * Where the backup NAME downloads from: GET /api/v1/backups/{name}/download. A plain link, which
 * carries the device and session cookies, so the browser saves the file as it arrives, for as long
 * as that takes: no API call, and no timeout.
 */
export function backupDownloadUrl(name: string): string {
  return `/api/v1/backups/${encodeURIComponent(name)}/download`;
}
