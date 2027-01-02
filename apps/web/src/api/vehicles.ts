import { infiniteQueryOptions } from '@tanstack/react-query';
import { api, call } from './client.ts';

/** Every query about vehicles starts with it, so that a change refreshes them all. */
export const VEHICLES_KEY = ['vehicles'] as const;

/**
 * GET /api/v1/vehicles?clientId=, a page at a time: the client's active vehicles, as its card
 * shows them (CLI-003).
 */
export function clientVehiclesQuery(clientId: string) {
  return infiniteQueryOptions({
    queryKey: [...VEHICLES_KEY, 'list', { clientId }],
    queryFn: ({ pageParam, signal }) =>
      call(() =>
        api.GET('/api/v1/vehicles', {
          params: {
            query: { clientId, ...(pageParam !== undefined && { cursor: pageParam }) },
          },
          signal,
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}
