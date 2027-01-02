import type {
  AddReadingRequest,
  CreateVehicleRequest,
  UpdateVehicleRequest,
  Vehicle,
  VehicleDuplicatesRequest,
} from '@motoservice/contracts';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { api, call } from './client.ts';

/** Every query about vehicles starts with it, so that a change refreshes them all. */
export const VEHICLES_KEY = ['vehicles'] as const;

/**
 * GET /api/v1/vehicles, a page at a time: the vehicles QUERY finds by VIN, registration number,
 * make or model, in make and model order, from the archive alone when ARCHIVED
 * (docs/modules/vehicles.md, VEH-003).
 */
export function vehiclesQuery(query: string, archived: boolean) {
  return infiniteQueryOptions({
    queryKey: [...VEHICLES_KEY, 'list', { query, archived }],
    queryFn: ({ pageParam, signal }) =>
      call(() =>
        api.GET('/api/v1/vehicles', {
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

/** GET /api/v1/vehicles/{vehicleId}: the vehicle's card, with its newest readings. */
export function vehicleQuery(vehicleId: string) {
  return queryOptions({
    queryKey: [...VEHICLES_KEY, 'one', vehicleId],
    queryFn: ({ signal }) =>
      call(() =>
        api.GET('/api/v1/vehicles/{vehicleId}', { params: { path: { vehicleId } }, signal }),
      ),
  });
}

/**
 * GET /api/v1/vehicles/{vehicleId}/readings: every reading of the vehicle, newest first, each in
 * its unit and with its author (VEH-005).
 */
export function readingsQuery(vehicleId: string) {
  return queryOptions({
    queryKey: [...VEHICLES_KEY, 'readings', vehicleId],
    queryFn: async ({ signal }) =>
      (
        await call(() =>
          api.GET('/api/v1/vehicles/{vehicleId}/readings', {
            params: { path: { vehicleId } },
            signal,
          }),
        )
      ).readings,
  });
}

/**
 * POST /api/v1/vehicles/duplicates: the vehicles, active or archived, with the same VIN as
 * REQUEST's. The form asks it before saving.
 */
export async function findVehicleDuplicates(request: VehicleDuplicatesRequest) {
  return (await call(() => api.POST('/api/v1/vehicles/duplicates', { body: request }))).matches;
}

/**
 * POST /api/v1/vehicles. IDEMPOTENCY_KEY stays the same while the form's input does, so that a
 * retry after a lost answer gets the vehicle it made, not a second one.
 */
export function createVehicle(body: CreateVehicleRequest, idempotencyKey: string) {
  return call(() =>
    api.POST('/api/v1/vehicles', {
      params: { header: { 'idempotency-key': idempotencyKey } },
      body,
    }),
  );
}

/** PATCH /api/v1/vehicles/{vehicleId}, as of the version the form read. */
export function updateVehicle(vehicleId: string, body: UpdateVehicleRequest) {
  return call(() =>
    api.PATCH('/api/v1/vehicles/{vehicleId}', { params: { path: { vehicleId } }, body }),
  );
}

/** POST /api/v1/vehicles/{vehicleId}/archive, as of the version the card showed. */
export function archiveVehicle(vehicle: Pick<Vehicle, 'id' | 'version'>) {
  return call(() =>
    api.POST('/api/v1/vehicles/{vehicleId}/archive', {
      params: { path: { vehicleId: vehicle.id } },
      body: { version: vehicle.version },
    }),
  );
}

/** POST /api/v1/vehicles/{vehicleId}/restore, as of the version the card showed. */
export function restoreVehicle(vehicle: Pick<Vehicle, 'id' | 'version'>) {
  return call(() =>
    api.POST('/api/v1/vehicles/{vehicleId}/restore', {
      params: { path: { vehicleId: vehicle.id } },
      body: { version: vehicle.version },
    }),
  );
}

/**
 * POST /api/v1/vehicles/{vehicleId}/readings. IDEMPOTENCY_KEY stays the same while the dialog's
 * input does, so that a retry after a lost answer never enters the reading twice.
 */
export function addReading(vehicleId: string, body: AddReadingRequest, idempotencyKey: string) {
  return call(() =>
    api.POST('/api/v1/vehicles/{vehicleId}/readings', {
      params: { path: { vehicleId }, header: { 'idempotency-key': idempotencyKey } },
      body,
    }),
  );
}
