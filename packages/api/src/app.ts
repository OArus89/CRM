import type { FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { authRoutes } from './modules/auth/routes.ts';
import { metaRoutes } from './modules/meta/routes.ts';
import { scanRoutes } from './modules/scan/routes.ts';
import type { ApiContext, ApiOptions } from './options.ts';
import { enforceRouteAccess, type RouteRecord } from './platform/access.ts';
import { authenticate, DEFAULT_AUTH_SETTINGS } from './platform/auth/caller.ts';
import { credentialsOf } from './platform/auth/credentials.ts';
import { installErrorHandlers } from './platform/errors.ts';
import { registerOpenApi } from './platform/openapi.ts';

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
  };
  const routes = enforceRouteAccess(app, (request) =>
    authenticate(context.db, credentialsOf(request), context.clock(), context.auth),
  );
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  installErrorHandlers(app);
  await registerOpenApi(app);
  await app.register(metaRoutes, { ...options, prefix: '/api/v1' });
  await app.register(authRoutes, { ...context, prefix: '/api/v1' });
  await app.register(scanRoutes, { prefix: '/api/v1' });
  return routes;
}
