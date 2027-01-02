import {
  createServiceRequest,
  errorResponse,
  IDEMPOTENCY_KEY_HEADER,
  idempotencyHeaders,
  service,
  serviceCategories,
  serviceListQuery,
  servicePage,
  serviceParams,
  updateServiceRequest,
  versionRequest,
} from '@motoservice/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ApiContext } from '../../options.ts';
import { callerOf } from '../../platform/access.ts';
import { ApiError } from '../../platform/errors.ts';
import {
  createService,
  getService,
  listServiceCategories,
  listServices,
  setServiceArchived,
  updateService,
  type Outcome,
  type Refusal,
} from './services.ts';

/** The error a refusal of a use case answers. */
function refusalError(refusal: Refusal): ApiError {
  switch (refusal.kind) {
    case 'not-found':
      return new ApiError('NOT_FOUND', 404, 'No such service');
    case 'service-archived':
      return new ApiError(
        'SERVICE_ARCHIVED',
        422,
        'The service is archived: restore it before changing it',
      );
    case 'conflict':
      return new ApiError('CONFLICT', 409, 'The service changed since it was read; read it again');
    case 'name-taken':
      return new ApiError(
        'SERVICE_NAME_TAKEN',
        409,
        'An active service in the same category has this name, whatever its case and spacing: nothing was saved',
      );
    case 'blank-name':
      return new ApiError(
        'VALIDATION_FAILED',
        400,
        'name has nothing to see in it: a service needs a name',
      );
    case 'blank-category':
      return new ApiError(
        'VALIDATION_FAILED',
        400,
        'category has nothing to see in it: leave it out to list every category',
      );
  }
}

/** What a use case did, or the error its refusal answers. */
function answer<T>(outcome: Outcome<T>): T {
  if (outcome.kind !== 'done') throw refusalError(outcome);
  return outcome.value;
}

/**
 * Services, the price list (spec §9.5, docs/modules/services.md): the list and search, the
 * categories in use, and creating, editing, archiving and restoring a service.
 */
export const servicesRoutes: FastifyPluginAsyncZod<ApiContext> = (app, { db, clock }) => {
  app.route({
    method: 'GET',
    url: '/services',
    config: { access: { requires: ['services.read'] } },
    schema: {
      operationId: 'listServices',
      summary: 'The price list, a page at a time, in name order',
      description:
        "Without query, every active service, or every archived one with archived=true; with category, only that category's. A query finds services with every word of it in their name or in their category, not necessarily the same one for every word, in any order and case.",
      tags: ['services'],
      querystring: serviceListQuery,
      response: { 200: servicePage, default: errorResponse },
    },
    handler: (request) => answer(listServices(db, callerOf(request).workshopId, request.query)),
  });

  app.route({
    method: 'GET',
    url: '/services/categories',
    config: { access: { requires: ['services.read'] } },
    schema: {
      operationId: 'listServiceCategories',
      summary: 'The categories in use',
      description:
        "Each category of the active services once, with its spelling, in name order: for the list's category filter, and for the form to suggest. A category only archived services have is left out.",
      tags: ['services'],
      response: { 200: serviceCategories, default: errorResponse },
    },
    handler: (request) => listServiceCategories(db, callerOf(request).workshopId),
  });

  app.route({
    method: 'POST',
    url: '/services',
    config: { access: { requires: ['services.create'] } },
    schema: {
      operationId: 'createService',
      summary: 'Adds a service to the price list',
      description:
        'Posts once per Idempotency-Key. An active service with the same name in the same category, whatever its case and spacing, gets SERVICE_NAME_TAKEN, and nothing is saved: the same key works once the clash is gone.',
      tags: ['services'],
      headers: idempotencyHeaders,
      body: createServiceRequest,
      response: { 201: service, default: errorResponse },
    },
    handler: (request, reply) => {
      const created = answer(
        createService(
          db,
          callerOf(request),
          request.headers[IDEMPOTENCY_KEY_HEADER],
          request.body,
          clock(),
        ),
      );
      void reply.code(201);
      return created;
    },
  });

  app.route({
    method: 'GET',
    url: '/services/:serviceId',
    config: { access: { requires: ['services.read'] } },
    schema: {
      operationId: 'getService',
      summary: 'A service',
      description: "An archived service too. Another workshop's service is NOT_FOUND.",
      tags: ['services'],
      params: serviceParams,
      response: { 200: service, default: errorResponse },
    },
    handler: (request) =>
      answer(getService(db, callerOf(request).workshopId, request.params.serviceId)),
  });

  app.route({
    method: 'PATCH',
    url: '/services/:serviceId',
    config: { access: { requires: ['services.edit'] } },
    schema: {
      operationId: 'updateService',
      summary: 'Changes the fields sent of a service',
      description:
        'The version must be the one the client read, or the answer is CONFLICT. A name or category that gives it the name of another active service in its category gets SERVICE_NAME_TAKEN. An archived service is SERVICE_ARCHIVED: restore it first. An edit that changes nothing answers the service as it is, with the same version. Work order lines made from the service keep what they copied.',
      tags: ['services'],
      params: serviceParams,
      body: updateServiceRequest,
      response: { 200: service, default: errorResponse },
    },
    handler: (request) =>
      answer(updateService(db, callerOf(request), request.params.serviceId, request.body, clock())),
  });

  app.route({
    method: 'POST',
    url: '/services/:serviceId/archive',
    config: { access: { requires: ['services.archive'] } },
    schema: {
      operationId: 'archiveService',
      summary: 'Archives a service',
      description:
        "It drops out of the default list, search, the categories and work orders' pickers, and shows in the archive; work order lines made from it keep what they copied. The version must be the one the client read, or the answer is CONFLICT; a service archived already is answered as it is, whatever the version, so that a retry after a lost answer succeeds.",
      tags: ['services'],
      params: serviceParams,
      body: versionRequest,
      response: { 200: service, default: errorResponse },
    },
    handler: (request) =>
      answer(
        setServiceArchived(
          db,
          callerOf(request),
          request.params.serviceId,
          { archive: true, version: request.body.version },
          clock(),
        ),
      ),
  });

  app.route({
    method: 'POST',
    url: '/services/:serviceId/restore',
    config: { access: { requires: ['services.archive'] } },
    schema: {
      operationId: 'restoreService',
      summary: 'Restores a service from the archive',
      description:
        'An active service that took its name in its category meanwhile gets SERVICE_NAME_TAKEN. The version must be the one the client read, or the answer is CONFLICT; an active service is answered as it is, whatever the version.',
      tags: ['services'],
      params: serviceParams,
      body: versionRequest,
      response: { 200: service, default: errorResponse },
    },
    handler: (request) =>
      answer(
        setServiceArchived(
          db,
          callerOf(request),
          request.params.serviceId,
          { archive: false, version: request.body.version },
          clock(),
        ),
      ),
  });

  return Promise.resolve();
};
