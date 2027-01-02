import {
  addReadingRequest,
  createVehicleRequest,
  errorResponse,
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
import { ApiError } from '../../platform/errors.ts';

/** What a route answers until its use case lands (#112). */
function notYet(): never {
  throw new ApiError('NOT_IMPLEMENTED', 501, 'Not implemented yet (#112)');
}

/**
 * The clients' vehicles and their readings (spec §9.3, §6, docs/modules/vehicles.md): the list
 * and search, the duplicate VIN check, creating, editing, archiving and restoring a vehicle, and
 * its mileage and engine-hours history.
 */
export const vehiclesRoutes: FastifyPluginAsyncZod<ApiContext> = (app) => {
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
    handler: notYet,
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
    handler: notYet,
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
    handler: notYet,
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
    handler: notYet,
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
    handler: notYet,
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
    handler: notYet,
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
    handler: notYet,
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
    handler: notYet,
  });

  app.route({
    method: 'POST',
    url: '/vehicles/:vehicleId/readings',
    config: { access: { requires: ['readings.create'] } },
    schema: {
      operationId: 'addVehicleReading',
      summary: 'Adds a mileage or engine-hours reading',
      description:
        "Posts once per Idempotency-Key. A reading lower than the one before it, or higher than the one after it, by date, needs readings.lower (FORBIDDEN) and a reason (REASON_REQUIRED). A date after today in the workshop's time zone is READING_DATE_IN_FUTURE; an archived vehicle is VEHICLE_ARCHIVED. Mileage takes the vehicle's current unit.",
      tags: ['vehicles'],
      params: vehicleParams,
      headers: idempotencyHeaders,
      body: addReadingRequest,
      response: { 201: vehicleReading, default: errorResponse },
    },
    handler: notYet,
  });

  return Promise.resolve();
};
