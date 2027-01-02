import {
  addReadingRequest,
  createVehicleRequest,
  errorResponse,
  IDEMPOTENCY_KEY_HEADER,
  idempotencyHeaders,
  readingHistory,
  updateVehicleRequest,
  vehicle,
  vehicleDuplicates,
  vehicleDuplicatesRequest,
  vehicleListQuery,
  vehiclePage,
  vehicleParams,
  vehicleReading,
  versionRequest,
} from '@motoservice/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ApiContext } from '../../options.ts';
import { callerOf } from '../../platform/access.ts';
import { ApiError } from '../../platform/errors.ts';
import { addReading, listReadings } from './readings.ts';
import {
  createVehicle,
  findVehicleDuplicates,
  getVehicle,
  listVehicles,
  setVehicleArchived,
  updateVehicle,
  type Outcome,
  type Refusal,
} from './vehicles.ts';

/** The error a refusal of a use case answers. */
function refusalError(refusal: Refusal): ApiError {
  switch (refusal.kind) {
    case 'not-found':
      return new ApiError('NOT_FOUND', 404, 'No such vehicle');
    case 'vehicle-archived':
      return new ApiError('VEHICLE_ARCHIVED', 422, 'The vehicle is archived: restore it first');
    case 'conflict':
      return new ApiError('CONFLICT', 409, 'The vehicle changed since it was read; read it again');
    case 'client-not-found':
      return new ApiError('CLIENT_NOT_FOUND', 422, 'No such client');
    case 'client-archived':
      return new ApiError(
        'CLIENT_ARCHIVED',
        422,
        'The client is archived: restore it, or choose another',
      );
    case 'possible-duplicate':
      return new ApiError(
        'POSSIBLE_DUPLICATE',
        409,
        'Another vehicle has the same VIN: send confirmDuplicate to save anyway',
      );
    case 'blank-make':
      return new ApiError(
        'VALIDATION_FAILED',
        400,
        'make has nothing to see in it: a vehicle needs a make',
      );
    case 'year-too-late':
      return new ApiError(
        'VALIDATION_FAILED',
        400,
        `The model year can be ${refusal.latest} at the latest`,
      );
    case 'not-a-date':
      return new ApiError('VALIDATION_FAILED', 400, 'takenOn is not a date of the calendar');
    case 'date-too-early':
      return new ApiError(
        'VALIDATION_FAILED',
        400,
        `takenOn can be ${refusal.earliest} at the earliest`,
      );
    case 'date-in-future':
      return new ApiError(
        'READING_DATE_IN_FUTURE',
        422,
        `The reading is dated after today, ${refusal.today}, in the workshop's time zone`,
      );
    case 'forbidden':
      return new ApiError('FORBIDDEN', 403, `Missing permission: ${refusal.permission}`);
    case 'reason-required':
      return new ApiError(
        'REASON_REQUIRED',
        422,
        refusal.subject === 'reading'
          ? 'The reading is lower than the one before it, or higher than the one after it: give a reason'
          : 'The vehicle has mileage readings: changing its mileage unit needs a reason',
      );
  }
}

/** What a use case did, or the error its refusal answers. */
function answer<T>(outcome: Outcome<T>): T {
  if (outcome.kind !== 'done') throw refusalError(outcome);
  return outcome.value;
}

/**
 * The clients' vehicles and their readings (spec §9.3, §6, docs/modules/vehicles.md): the list
 * and search, the duplicate VIN check, creating, editing, archiving and restoring a vehicle, and
 * its mileage and engine-hours history.
 */
export const vehiclesRoutes: FastifyPluginAsyncZod<ApiContext> = (app, { db, clock }) => {
  /** The Idempotency-Key of a posting, and the server's time of it. */
  const postingOf = (request: {
    readonly headers: { readonly [IDEMPOTENCY_KEY_HEADER]: string };
  }) => ({
    key: request.headers[IDEMPOTENCY_KEY_HEADER],
    now: clock(),
  });

  app.route({
    method: 'GET',
    url: '/vehicles',
    config: { access: { requires: ['vehicles.read'] } },
    schema: {
      operationId: 'listVehicles',
      summary: 'The vehicles, a page at a time, in make and model order',
      description:
        "Without query, every active vehicle, or every archived one with archived=true; clientId lists one client's. A query finds vehicles whose VIN or registration number holds it, whatever its case, spacing and script, or with every word of it in their make and model.",
      tags: ['vehicles'],
      querystring: vehicleListQuery,
      response: { 200: vehiclePage, default: errorResponse },
    },
    handler: (request) => listVehicles(db, callerOf(request), request.query),
  });

  app.route({
    method: 'POST',
    url: '/vehicles/duplicates',
    config: { access: { requires: ['vehicles.read'] } },
    schema: {
      operationId: 'findVehicleDuplicates',
      summary: 'The vehicles with a VIN',
      description:
        'The vehicles, active or archived, with the same VIN or frame number, whatever its case, spacing and script. A form asks before saving, and shows the matches: a duplicate VIN is a warning, not an error.',
      tags: ['vehicles'],
      body: vehicleDuplicatesRequest,
      response: { 200: vehicleDuplicates, default: errorResponse },
    },
    handler: (request) => ({
      matches: findVehicleDuplicates(db, callerOf(request), request.body),
    }),
  });

  app.route({
    method: 'POST',
    url: '/vehicles',
    config: { access: { requires: ['vehicles.create'] } },
    schema: {
      operationId: 'createVehicle',
      summary: 'Creates a vehicle for a client',
      description:
        'Posts once per Idempotency-Key. The client must be active: CLIENT_NOT_FOUND or CLIENT_ARCHIVED otherwise. A VIN another vehicle has gets POSSIBLE_DUPLICATE, and nothing is saved, unless confirmDuplicate is true.',
      tags: ['vehicles'],
      headers: idempotencyHeaders,
      body: createVehicleRequest,
      response: { 201: vehicle, default: errorResponse },
    },
    handler: (request, reply) => {
      const created = answer(
        createVehicle(db, callerOf(request), request.body, postingOf(request)),
      );
      void reply.code(201);
      return created;
    },
  });

  app.route({
    method: 'GET',
    url: '/vehicles/:vehicleId',
    config: { access: { requires: ['vehicles.read'] } },
    schema: {
      operationId: 'getVehicle',
      summary: 'A vehicle, with its newest readings',
      description: "An archived vehicle too. Another workshop's vehicle is NOT_FOUND.",
      tags: ['vehicles'],
      params: vehicleParams,
      response: { 200: vehicle, default: errorResponse },
    },
    handler: (request) => answer(getVehicle(db, callerOf(request), request.params.vehicleId)),
  });

  app.route({
    method: 'PATCH',
    url: '/vehicles/:vehicleId',
    config: { access: { requires: ['vehicles.edit'] } },
    schema: {
      operationId: 'updateVehicle',
      summary: 'Changes the fields sent of a vehicle',
      description:
        'The version must be the one the client read, or the answer is CONFLICT. A new client must be active. A changed VIN that another vehicle has gets POSSIBLE_DUPLICATE unless confirmDuplicate is true. Changing the mileage unit after mileage readings needs readings.lower (FORBIDDEN) and a reason (REASON_REQUIRED). An archived vehicle is VEHICLE_ARCHIVED: restore it first.',
      tags: ['vehicles'],
      params: vehicleParams,
      body: updateVehicleRequest,
      response: { 200: vehicle, default: errorResponse },
    },
    handler: (request) =>
      answer(updateVehicle(db, callerOf(request), request.params.vehicleId, request.body, clock())),
  });

  app.route({
    method: 'POST',
    url: '/vehicles/:vehicleId/archive',
    config: { access: { requires: ['vehicles.archive'] } },
    schema: {
      operationId: 'archiveVehicle',
      summary: 'Archives a vehicle',
      description:
        'It drops out of the list, search, scanning and pickers; its history stays. The version must be the one the client read, or the answer is CONFLICT; a vehicle archived already is answered as it is, whatever the version.',
      tags: ['vehicles'],
      params: vehicleParams,
      body: versionRequest,
      response: { 200: vehicle, default: errorResponse },
    },
    handler: (request) =>
      answer(
        setVehicleArchived(
          db,
          callerOf(request),
          request.params.vehicleId,
          { archive: true, version: request.body.version },
          clock(),
        ),
      ),
  });

  app.route({
    method: 'POST',
    url: '/vehicles/:vehicleId/restore',
    config: { access: { requires: ['vehicles.archive'] } },
    schema: {
      operationId: 'restoreVehicle',
      summary: 'Restores a vehicle from the archive',
      description:
        'The version must be the one the client read, or the answer is CONFLICT; an active vehicle is answered as it is, whatever the version.',
      tags: ['vehicles'],
      params: vehicleParams,
      body: versionRequest,
      response: { 200: vehicle, default: errorResponse },
    },
    handler: (request) =>
      answer(
        setVehicleArchived(
          db,
          callerOf(request),
          request.params.vehicleId,
          { archive: false, version: request.body.version },
          clock(),
        ),
      ),
  });

  app.route({
    method: 'GET',
    url: '/vehicles/:vehicleId/readings',
    config: { access: { requires: ['vehicles.read'] } },
    schema: {
      operationId: 'listVehicleReadings',
      summary: "A vehicle's mileage and engine-hours history",
      description:
        'Every reading, newest first: by date, and by entry within a date. Readings are never changed or removed.',
      tags: ['vehicles'],
      params: vehicleParams,
      response: { 200: readingHistory, default: errorResponse },
    },
    handler: (request) => answer(listReadings(db, callerOf(request), request.params.vehicleId)),
  });

  app.route({
    method: 'POST',
    url: '/vehicles/:vehicleId/readings',
    config: { access: { requires: ['readings.create'] } },
    schema: {
      operationId: 'addVehicleReading',
      summary: 'Adds a mileage or engine-hours reading',
      description:
        "Posts once per Idempotency-Key. A reading lower than the one before it, or higher than the one after it, by date, needs readings.lower (FORBIDDEN) and a reason (REASON_REQUIRED). A date after today in the workshop's time zone is READING_DATE_IN_FUTURE; an archived vehicle is VEHICLE_ARCHIVED. Mileage takes the vehicle's current unit. With workOrderId, the reading is entered with that work order, which must be an open order of this vehicle that the caller sees: WORK_ORDER_NOT_FOUND otherwise.",
      tags: ['vehicles'],
      params: vehicleParams,
      headers: idempotencyHeaders,
      body: addReadingRequest,
      response: { 201: vehicleReading, default: errorResponse },
    },
    handler: (request, reply) => {
      const { vehicleId } = request.params;
      // A reading entered with a work order comes with #162; until then none is stored without
      // the order it names.
      if (request.body.workOrderId !== undefined) {
        throw new ApiError('NOT_IMPLEMENTED', 501, 'Readings with a work order: not yet (#162)');
      }
      const added = answer(
        addReading(db, callerOf(request), vehicleId, request.body, postingOf(request)),
      );
      void reply.code(201);
      return added;
    },
  });

  return Promise.resolve();
};
