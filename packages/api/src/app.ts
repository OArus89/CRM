import type { FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { authRoutes } from './modules/auth/routes.ts';
import { backupsRoutes } from './modules/backups/routes.ts';
import { devicesRoutes } from './modules/devices/routes.ts';
import { metaRoutes } from './modules/meta/routes.ts';
import { scanRoutes } from './modules/scan/routes.ts';
import { setupRoutes } from './modules/setup/routes.ts';
import type { ApiContext, ApiOptions } from './options.ts';
import { enforceRouteAccess, safeModeGate, type RouteRecord } from './platform/access.ts';
import { authenticate, DEFAULT_AUTH_SETTINGS } from './platform/auth/caller.ts';
import { credentialsOf } from './platform/auth/credentials.ts';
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
    setupCode: options.setupCode,
    pairing: options.pairing ?? (() => undefined),
    backups: options.backups ?? (() => undefined),
    safeMode: options.safeMode ?? false,
  };
  let setupCode = options.setupCode;
  if (context.safeMode) safeModeGate(app);
  const routes = enforceRouteAccess(app, (request) => {
    const authentication = authenticate(
      context.db,
      credentialsOf(request),
      context.clock(),
      context.auth,
    );
    // A device reached the server with its credential, so the setup is done (setupStage): its
    // code is spent, once, so that install.sh and the journal stop showing it.
    if (authentication.kind === 'signed-in' && setupCode !== undefined) {
      const spent = setupCode;
      setupCode = undefined;
      void spent.spend().catch((error: unknown) => {
        request.log.error(
          { err: error },
          'The setup is done, but its code stays in its file until the next start',
        );
      });
    }
    return authentication;
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  installErrorHandlers(app);
  acceptEmptyJsonBodies(app);
  await registerOpenApi(app);
  await app.register(metaRoutes, { ...options, prefix: '/api/v1' });
  await app.register(setupRoutes, { ...context, prefix: '/api/v1' });
  await app.register(authRoutes, { ...context, prefix: '/api/v1' });
  await app.register(scanRoutes, { prefix: '/api/v1' });
  await app.register(devicesRoutes, { ...context, prefix: '/api/v1' });
  await app.register(backupsRoutes, { ...context, prefix: '/api/v1' });
  return routes;
}
