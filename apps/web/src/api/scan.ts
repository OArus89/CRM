import { api, call } from './client.ts';

/** POST /api/v1/scan/resolve: what a scanned code refers to (architecture §11). */
export function resolveScan(code: string) {
  return call(() => api.POST('/api/v1/scan/resolve', { body: { code } }));
}
