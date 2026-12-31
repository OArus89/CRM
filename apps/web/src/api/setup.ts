import type { SetupRequest, SetupRestoreRequest } from '@motoservice/contracts';
import { queryOptions } from '@tanstack/react-query';
import { api, call, isTransient } from './client.ts';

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

/**
 * POST /api/v1/setup/restore: with the setup code, asks the server to restore a backup in place of
 * its setup. The browser gets a device cookie, which the restored data pairs; once the server has
 * checked the backup, it answers, then restarts and restores it.
 */
export function restoreAtSetup(body: SetupRestoreRequest) {
  return call(() => api.POST('/api/v1/setup/restore', { body }));
}
