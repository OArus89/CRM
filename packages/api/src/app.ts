import type { FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { authRoutes } from './modules/auth/routes.ts';
import { backupsRoutes } from './modules/backups/routes.ts';
import { clientsRoutes } from './modules/clients/routes.ts';
import { devicesRoutes } from './modules/devices/routes.ts';
import { metaRoutes } from './modules/meta/routes.ts';
import { scanRoutes } from './modules/scan/routes.ts';
import { servicesRoutes } from './modules/services/routes.ts';
import { setupRoutes } from './modules/setup/routes.ts';
import { usersRoutes } from './modules/users/routes.ts';
import { vehiclesRoutes } from './modules/vehicles/routes.ts';
import { workOrdersRoutes } from './modules/work-orders/routes.ts';
import { workshopRoutes } from './modules/workshop/routes.ts';
import type { ApiContext, ApiOptions } from './options.ts';
import { enforceRouteAccess, safeModeGate, type RouteRecord } from './platform/access.ts';
import { authenticate, DEFAULT_AUTH_SETTINGS } from './platform/auth/caller.ts';
import { credentialsOf } from './platform/auth/credentials.ts';
import { OwnPasswordLimit } from './platform/auth/own-password.ts';
import { installErrorHandlers } from './platform/errors.ts';
import { registerOpenApi } from './platform/openapi.ts';

/**
 * Takes an empty body labelled JSON for no body, as some HTTP clients send with a POST that has
 * none, such as signing out. Fastify refuses it otherwise; anything else still goes through its own
 * parser, which refuses prototype poisoning.
 */
function acceptEmptyJsonBodies(app: FastifyInstance): void {
  const json = app.getDefaultJsonParser('error', 'error');
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    // parseAs: 'string' hands over a string; the type allows a Buffer too.
    const text = typeof body === 'string' ? body : body.toString('utf8');
    if (text === '') done(null, undefined);
    // The default parser answers through DONE; its type allows a promise as well.
    else void json(request, text, done);
  });
}

/** Tells web clients which server release answered (architecture §8, Clients). */
export const SERVER_VERSION_HEADER = 'x-motoservice-version';

/**
 * Sets up `app` as the API server: route access, validation, error responses, the OpenAPI
 * document and the `/api/v1` routes. Call it on a fresh instance, before anything else is
 * registered. Returns the registered routes, for the route-walk test.
 */
export async function registerApi(
  app: FastifyInstance,
  options: ApiOptions,
): Promise<readonly RouteRecord[]> {
  // First, so even a request that fails the access check carries the header.
  app.addHook('onRequest', (_request, reply, done) => {
    reply.header(SERVER_VERSION_HEADER, options.serverVersion);
    done();
  });
  const context: ApiContext = {
    db: options.database,
    clock: options.clock ?? Date.now,
    auth: { ...DEFAULT_AUTH_SETTINGS, ...options.auth },
    ownPassword: new OwnPasswordLimit(),
    pairing: options.pairing ?? (() => undefined),
    backups: options.backups ?? (() => undefined),
    safeMode: options.safeMode ?? false,
  };
  if (context.safeMode) safeModeGate(app);
  const routes = enforceRouteAccess(app, (request) =>
    authenticate(context.db, credentialsOf(request), context.clock(), context.auth),
  );
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  installErrorHandlers(app);
  acceptEmptyJsonBodies(app);
  await registerOpenApi(app);
  await app.register(metaRoutes, { ...options, prefix: '/api/v1' });
  await app.register(setupRoutes, { ...context, prefix: '/api/v1' });
  await app.register(authRoutes, { ...context, prefix: '/api/v1' });
  await app.register(scanRoutes, { ...context, prefix: '/api/v1' });
  await app.register(devicesRoutes, { ...context, prefix: '/api/v1' });
  await app.register(usersRoutes, { ...context, prefix: '/api/v1' });
  await app.register(backupsRoutes, { ...context, prefix: '/api/v1' });
  await app.register(clientsRoutes, { ...context, prefix: '/api/v1' });
  await app.register(vehiclesRoutes, { ...context, prefix: '/api/v1' });
  await app.register(servicesRoutes, { ...context, prefix: '/api/v1' });
  await app.register(workOrdersRoutes, { ...context, prefix: '/api/v1' });
  await app.register(workshopRoutes, { ...context, prefix: '/api/v1' });
  return routes;
}
