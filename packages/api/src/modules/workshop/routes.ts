import {
  errorResponse,
  updateWorkshopSettingsRequest,
  workshopSettings,
} from '@motoservice/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ApiContext } from '../../options.ts';
import { ApiError } from '../../platform/errors.ts';

/** What a route answers until its use case lands (#163). */
function notYet(): never {
  throw new ApiError('NOT_IMPLEMENTED', 501, 'Not implemented yet (#163)');
}

/**
 * The workshop's own settings (docs/modules/work-orders.md, decision 9): so far the print details,
 * which the printed documents carry under its name, and which only the owner changes.
 */
export const workshopRoutes: FastifyPluginAsyncZod<ApiContext> = (app) => {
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
    handler: notYet,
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
    handler: notYet,
  });

  return Promise.resolve();
};
