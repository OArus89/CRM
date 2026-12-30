import type { SetupRequest } from '@motoservice/contracts';
import { queryOptions } from '@tanstack/react-query';
import { api, call, ServerUnreachableError } from './client.ts';

/** GET /api/v1/setup: whether the server still waits for its setup (architecture §6). */
export const setupQuery = queryOptions({
  queryKey: ['setup'],
  queryFn: ({ signal }) => call(() => api.GET('/api/v1/setup', { signal })),
  refetchInterval: (query) => (query.state.error instanceof ServerUnreachableError ? 5_000 : false),
});

/** POST /api/v1/setup: the browser gets the device and session cookies. */
export function setUp(body: SetupRequest) {
  return call(() => api.POST('/api/v1/setup', { body }));
}
