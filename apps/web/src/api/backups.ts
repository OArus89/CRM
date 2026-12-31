import { queryOptions } from '@tanstack/react-query';
import { api, call } from './client.ts';

export const BACKUPS_KEY = ['backups'] as const;

/** GET /api/v1/backups: the backups the server keeps, and how the latest fared (architecture §15). */
export const backupsQuery = queryOptions({
  queryKey: BACKUPS_KEY,
  queryFn: ({ signal }) => call(() => api.GET('/api/v1/backups', { signal })),
});

/** POST /api/v1/backups: makes a backup now. It answers once the backup has passed its check. */
export function createBackup() {
  return call(() => api.POST('/api/v1/backups'));
}

/**
 * Where the backup NAME downloads from: GET /api/v1/backups/{name}/download. A plain link, which
 * carries the device and session cookies, so the browser saves the file as it arrives.
 */
export function backupDownloadUrl(name: string): string {
  return `/api/v1/backups/${encodeURIComponent(name)}/download`;
}
