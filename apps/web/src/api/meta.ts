import { queryOptions } from '@tanstack/react-query';
import { api, call } from './client.ts';

/** GET /api/v1/meta, polled so that a lost connection shows up even on an idle page. */
export const metaQuery = queryOptions({
  queryKey: ['meta'],
  queryFn: ({ signal }) => call(() => api.GET('/api/v1/meta', { signal })),
  refetchInterval: 30_000,
});
