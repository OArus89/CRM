import type {
  Client,
  ClientDuplicatesRequest,
  CreateClientRequest,
  UpdateClientRequest,
} from '@motoservice/contracts';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { api, call } from './client.ts';

/** Every query about clients starts with it, so that a change refreshes them all. */
export const CLIENTS_KEY = ['clients'] as const;

/**
 * GET /api/v1/clients, a page at a time: the clients whose name or phone QUERY finds, in name
 * order, from the archive alone when ARCHIVED (docs/modules/clients.md, CLI-002).
 */
export function clientsQuery(query: string, archived: boolean) {
  return infiniteQueryOptions({
    queryKey: [...CLIENTS_KEY, 'list', { query, archived }],
    queryFn: ({ pageParam, signal }) =>
      call(() =>
        api.GET('/api/v1/clients', {
          params: {
            query: {
              ...(query !== '' && { query }),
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

/** How many clients a picker lists at once: typing more narrows them down. */
const PICKER_LIMIT = 10;

/**
 * GET /api/v1/clients?query=, the first page only: the active clients whose name or phone QUERY
 * finds, for a picker such as the vehicle form's.
 */
export function clientPickerQuery(query: string) {
  return queryOptions({
    queryKey: [...CLIENTS_KEY, 'picker', { query }],
    queryFn: ({ signal }) =>
      call(() =>
        api.GET('/api/v1/clients', {
          params: { query: { query, limit: PICKER_LIMIT } },
          signal,
        }),
      ),
  });
}

/** GET /api/v1/clients/{clientId}: the client's card. */
export function clientQuery(clientId: string) {
  return queryOptions({
    queryKey: [...CLIENTS_KEY, 'one', clientId],
    queryFn: ({ signal }) =>
      call(() => api.GET('/api/v1/clients/{clientId}', { params: { path: { clientId } }, signal })),
  });
}

/**
 * POST /api/v1/clients/duplicates: the clients, active or archived, with the same name or phone
 * as REQUEST's (CLI-005). The form asks it before saving.
 */
export async function findClientDuplicates(request: ClientDuplicatesRequest) {
  return (await call(() => api.POST('/api/v1/clients/duplicates', { body: request }))).matches;
}

/**
 * POST /api/v1/clients. IDEMPOTENCY_KEY stays the same while the form's input does, so that a
 * retry after a lost answer gets the client it made, not a second one.
 */
export function createClient(body: CreateClientRequest, idempotencyKey: string) {
  return call(() =>
    api.POST('/api/v1/clients', {
      params: { header: { 'idempotency-key': idempotencyKey } },
      body,
    }),
  );
}

/** PATCH /api/v1/clients/{clientId}, as of the version the form read. */
export function updateClient(clientId: string, body: UpdateClientRequest) {
  return call(() =>
    api.PATCH('/api/v1/clients/{clientId}', { params: { path: { clientId } }, body }),
  );
}

/** POST /api/v1/clients/{clientId}/archive, as of the version the card showed. */
export function archiveClient(client: Pick<Client, 'id' | 'version'>) {
  return call(() =>
    api.POST('/api/v1/clients/{clientId}/archive', {
      params: { path: { clientId: client.id } },
      body: { version: client.version },
    }),
  );
}

/** POST /api/v1/clients/{clientId}/restore, as of the version the card showed. */
export function restoreClient(client: Pick<Client, 'id' | 'version'>) {
  return call(() =>
    api.POST('/api/v1/clients/{clientId}/restore', {
      params: { path: { clientId: client.id } },
      body: { version: client.version },
    }),
  );
}
