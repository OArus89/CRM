import {
  client,
  clientDuplicates,
  clientDuplicatesRequest,
  clientListQuery,
  clientPage,
  clientParams,
  createClientRequest,
  errorResponse,
  IDEMPOTENCY_KEY_HEADER,
  idempotencyHeaders,
  updateClientRequest,
  versionRequest,
} from '@motoservice/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ApiContext } from '../../options.ts';
import { callerOf } from '../../platform/access.ts';
import { ApiError } from '../../platform/errors.ts';
import {
  archiveClient,
  createClient,
  findDuplicates,
  getClient,
  listClients,
  restoreClient,
  updateClient,
  type Archiving,
} from './clients.ts';

function notFound(): ApiError {
  return new ApiError('NOT_FOUND', 404, 'No such client');
}

function conflict(): ApiError {
  return new ApiError('CONFLICT', 409, 'The client changed since it was read; read it again');
}

function possibleDuplicate(): ApiError {
  return new ApiError(
    'POSSIBLE_DUPLICATE',
    409,
    'Another client has the same name or phone: nothing was saved. Show the matches of POST /clients/duplicates, then send confirmDuplicate: true to save anyway',
  );
}

/** A field that the schema let through, but that the use case can't keep as it came. */
function invalid(message: string): ApiError {
  return new ApiError('VALIDATION_FAILED', 400, message);
}

/** The client an archive or a restore answers with, or why it can't. */
function archivingAnswer(result: Archiving) {
  switch (result.kind) {
    case 'done':
      return result.client;
    case 'not-found':
      throw notFound();
    case 'conflict':
      throw conflict();
  }
}

/**
 * Clients (spec §9.2, docs/modules/clients.md): the list and search, the duplicate check, and
 * creating, editing, archiving and restoring a client.
 */
export const clientsRoutes: FastifyPluginAsyncZod<ApiContext> = (app, { db, clock }) => {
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
    handler: (request) => listClients(db, callerOf(request).workshopId, request.query),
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
    handler: (request) => ({
      matches: findDuplicates(db, callerOf(request).workshopId, request.body),
    }),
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
    handler: (request, reply) => {
      const result = createClient(
        db,
        callerOf(request),
        request.headers[IDEMPOTENCY_KEY_HEADER],
        request.body,
        clock(),
      );
      if (result.kind === 'possible-duplicate') throw possibleDuplicate();
      if (result.kind === 'invalid') throw invalid(result.message);
      void reply.code(201);
      return result.client;
    },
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
    handler: (request) => {
      const found = getClient(db, callerOf(request).workshopId, request.params.clientId);
      if (found === undefined) throw notFound();
      return found;
    },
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
    handler: (request) => {
      const result = updateClient(
        db,
        callerOf(request),
        request.params.clientId,
        request.body,
        clock(),
      );
      switch (result.kind) {
        case 'updated':
          return result.client;
        case 'not-found':
          throw notFound();
        case 'archived':
          throw new ApiError(
            'CLIENT_ARCHIVED',
            422,
            'The client is archived: restore it before changing it',
          );
        case 'conflict':
          throw conflict();
        case 'possible-duplicate':
          throw possibleDuplicate();
        case 'invalid':
          throw invalid(result.message);
      }
    },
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
    handler: (request) =>
      archivingAnswer(
        archiveClient(
          db,
          callerOf(request),
          request.params.clientId,
          request.body.version,
          clock(),
        ),
      ),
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
    handler: (request) =>
      archivingAnswer(
        restoreClient(
          db,
          callerOf(request),
          request.params.clientId,
          request.body.version,
          clock(),
        ),
      ),
  });

  return Promise.resolve();
};
