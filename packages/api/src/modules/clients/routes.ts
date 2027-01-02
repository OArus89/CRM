import {
  client,
  clientDuplicates,
  clientDuplicatesRequest,
  clientListQuery,
  clientPage,
  clientParams,
  createClientRequest,
  errorResponse,
  idempotencyHeaders,
  updateClientRequest,
  versionRequest,
} from '@motoservice/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ApiContext } from '../../options.ts';
import { ApiError } from '../../platform/errors.ts';

/** What a route answers until its use case lands (#111). */
function notYet(): never {
  throw new ApiError('NOT_IMPLEMENTED', 501, 'Not implemented yet (#111)');
}

/**
 * Clients (spec §9.2, docs/modules/clients.md): the list and search, the duplicate check, and
 * creating, editing, archiving and restoring a client.
 */
export const clientsRoutes: FastifyPluginAsyncZod<ApiContext> = (app) => {
  app.route({
    method: 'GET',
    url: '/clients',
    config: { access: { requires: ['clients.read'] } },
    schema: {
      operationId: 'listClients',
      summary: 'The clients, a page at a time, in name order',
      description:
        'Without query, every active client, or every archived one with archived=true. A query finds clients by every word of their name, in any order and case, or by 3 digits or more of their phone, with 8 read as 7 at the start.',
      tags: ['clients'],
      querystring: clientListQuery,
      response: { 200: clientPage, default: errorResponse },
    },
    handler: notYet,
  });

  app.route({
    method: 'POST',
    url: '/clients/duplicates',
    config: { access: { requires: ['clients.read'] } },
    schema: {
      operationId: 'findClientDuplicates',
      summary: 'The possible duplicates of a new client, or of an edit',
      description:
        'The clients, active or archived, with the same name, whatever its case and spacing, or the same phone, however it is written. A form asks before saving, and shows the matches. It reads nothing else, though it is a POST: names and phones stay out of URLs and logs.',
      tags: ['clients'],
      body: clientDuplicatesRequest,
      response: { 200: clientDuplicates, default: errorResponse },
    },
    handler: notYet,
  });

  app.route({
    method: 'POST',
    url: '/clients',
    config: { access: { requires: ['clients.create'] } },
    schema: {
      operationId: 'createClient',
      summary: 'Creates a client',
      description:
        'Posts once per Idempotency-Key. A possible duplicate gets POSSIBLE_DUPLICATE, and nothing is saved, unless confirmDuplicate is true.',
      tags: ['clients'],
      headers: idempotencyHeaders,
      body: createClientRequest,
      response: { 201: client, default: errorResponse },
    },
    handler: notYet,
  });

  app.route({
    method: 'GET',
    url: '/clients/:clientId',
    config: { access: { requires: ['clients.read'] } },
    schema: {
      operationId: 'getClient',
      summary: 'A client',
      description:
        "An archived client too. Its vehicles are listed by GET /vehicles?clientId=, for a caller with vehicles.read. Another workshop's client is NOT_FOUND.",
      tags: ['clients'],
      params: clientParams,
      response: { 200: client, default: errorResponse },
    },
    handler: notYet,
  });

  app.route({
    method: 'PATCH',
    url: '/clients/:clientId',
    config: { access: { requires: ['clients.edit'] } },
    schema: {
      operationId: 'updateClient',
      summary: 'Changes the fields sent of a client',
      description:
        'The version must be the one the client read, or the answer is CONFLICT. A changed name or phone that matches another client gets POSSIBLE_DUPLICATE unless confirmDuplicate is true. An archived client is CLIENT_ARCHIVED: restore it first.',
      tags: ['clients'],
      params: clientParams,
      body: updateClientRequest,
      response: { 200: client, default: errorResponse },
    },
    handler: notYet,
  });

  app.route({
    method: 'POST',
    url: '/clients/:clientId/archive',
    config: { access: { requires: ['clients.archive'] } },
    schema: {
      operationId: 'archiveClient',
      summary: 'Archives a client',
      description:
        'It drops out of the list, search and pickers; its vehicles and history stay. The version must be the one the client read, or the answer is CONFLICT; a client archived already is answered as it is, whatever the version, so that a retry after a lost answer succeeds.',
      tags: ['clients'],
      params: clientParams,
      body: versionRequest,
      response: { 200: client, default: errorResponse },
    },
    handler: notYet,
  });

  app.route({
    method: 'POST',
    url: '/clients/:clientId/restore',
    config: { access: { requires: ['clients.archive'] } },
    schema: {
      operationId: 'restoreClient',
      summary: 'Restores a client from the archive',
      description:
        'The version must be the one the client read, or the answer is CONFLICT; an active client is answered as it is, whatever the version.',
      tags: ['clients'],
      params: clientParams,
      body: versionRequest,
      response: { 200: client, default: errorResponse },
    },
    handler: notYet,
  });

  return Promise.resolve();
};
