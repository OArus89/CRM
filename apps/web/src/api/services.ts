import type { CreateServiceRequest, Service, UpdateServiceRequest } from '@motoservice/contracts';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { api, call } from './client.ts';

/** Every query about the price list starts with it, so that a change refreshes them all. */
export const SERVICES_KEY = ['services'] as const;

/**
 * GET /api/v1/services, a page at a time: the services whose name or category QUERY finds, of
 * CATEGORY alone when there is one, in name order, from the archive alone when ARCHIVED
 * (docs/modules/services.md, The list).
 */
export function servicesQuery(query: string, category: string | undefined, archived: boolean) {
  return infiniteQueryOptions({
    queryKey: [...SERVICES_KEY, 'list', { query, category: category ?? null, archived }],
    queryFn: ({ pageParam, signal }) =>
      call(() =>
        api.GET('/api/v1/services', {
          params: {
            query: {
              ...(query !== '' && { query }),
              ...(category !== undefined && { category }),
              archived: archived ? 'true' : 'false',
              ...(pageParam !== undefined && { cursor: pageParam }),
            },
          },
          signal,
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/**
 * GET /api/v1/services/categories: each category of the active services once, as they spell it,
 * in name order, for the list's filter and the form's suggestions.
 */
export function serviceCategoriesQuery() {
  return queryOptions({
    queryKey: [...SERVICES_KEY, 'categories'],
    queryFn: async ({ signal }) =>
      (await call(() => api.GET('/api/v1/services/categories', { signal }))).categories,
  });
}

/** GET /api/v1/services/{serviceId}: the service, archived or not. */
export function serviceQuery(serviceId: string) {
  return queryOptions({
    queryKey: [...SERVICES_KEY, 'one', serviceId],
    queryFn: ({ signal }) =>
      call(() =>
        api.GET('/api/v1/services/{serviceId}', { params: { path: { serviceId } }, signal }),
      ),
  });
}

/**
 * POST /api/v1/services. IDEMPOTENCY_KEY stays the same while the form's input does, so that a
 * retry after a lost answer gets the service it made, not a second one.
 */
export function createService(body: CreateServiceRequest, idempotencyKey: string) {
  return call(() =>
    api.POST('/api/v1/services', {
      params: { header: { 'idempotency-key': idempotencyKey } },
      body,
    }),
  );
}

/** PATCH /api/v1/services/{serviceId}, as of the version the form read. */
export function updateService(serviceId: string, body: UpdateServiceRequest) {
  return call(() =>
    api.PATCH('/api/v1/services/{serviceId}', { params: { path: { serviceId } }, body }),
  );
}

/** POST /api/v1/services/{serviceId}/archive, as of the version the page showed. */
export function archiveService(service: Pick<Service, 'id' | 'version'>) {
  return call(() =>
    api.POST('/api/v1/services/{serviceId}/archive', {
      params: { path: { serviceId: service.id } },
      body: { version: service.version },
    }),
  );
}

/** POST /api/v1/services/{serviceId}/restore, as of the version the page showed. */
export function restoreService(service: Pick<Service, 'id' | 'version'>) {
  return call(() =>
    api.POST('/api/v1/services/{serviceId}/restore', {
      params: { path: { serviceId: service.id } },
      body: { version: service.version },
    }),
  );
}
