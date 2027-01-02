import {
  errorResponse,
  updateWorkshopSettingsRequest,
  workshopSettings,
} from '@motoservice/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ApiContext } from '../../options.ts';
import { callerOf } from '../../platform/access.ts';
import { ApiError } from '../../platform/errors.ts';
import {
  getWorkshopSettings,
  updateWorkshopSettings,
  type Outcome,
  type Refusal,
} from './workshop.ts';

/** The error a refusal of a use case answers. */
function refusalError(refusal: Refusal): ApiError {
  switch (refusal.kind) {
    case 'conflict':
      return new ApiError(
        'CONFLICT',
        409,
        "The workshop's settings changed since they were read; read them again",
      );
  }
}

/** What a use case did, or the error its refusal answers. */
function answer<T>(outcome: Outcome<T>): T {
  if (outcome.kind !== 'done') throw refusalError(outcome);
  return outcome.value;
}

/**
 * The workshop's own settings (docs/modules/work-orders.md, decision 9): so far the print details,
 * which the printed documents carry under its name, and which only the owner changes.
 */
export const workshopRoutes: FastifyPluginAsyncZod<ApiContext> = (app, { db, clock }) => {
  app.route({
    method: 'GET',
    url: '/workshop',
    config: { access: { requires: ['workshop.edit'] } },
    schema: {
      operationId: 'getWorkshopSettings',
      summary: "The workshop's settings, for their form",
      description: 'Its name and print details, with the version to send back with a change.',
      tags: ['workshop'],
      response: { 200: workshopSettings, default: errorResponse },
    },
    handler: (request) => getWorkshopSettings(db, callerOf(request).workshopId),
  });

  app.route({
    method: 'PATCH',
    url: '/workshop',
    config: { access: { requires: ['workshop.edit'] } },
    schema: {
      operationId: 'updateWorkshopSettings',
      summary: "Changes the workshop's print details",
      description:
        'The version must be the one the client read, or the answer is CONFLICT, even for a save that changes nothing, which answers the workshop as it is. The session shows the new print details at once.',
      tags: ['workshop'],
      body: updateWorkshopSettingsRequest,
      response: { 200: workshopSettings, default: errorResponse },
    },
    handler: (request) =>
      answer(updateWorkshopSettings(db, callerOf(request), request.body, clock())),
  });

  return Promise.resolve();
};
