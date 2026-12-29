import type { FastifyInstance } from 'fastify';
import { ApiError } from './errors.ts';

/**
 * A code from the permission catalog, such as `work_orders.read`. It becomes a union of the
 * catalog's codes when the catalog lands with authentication (R0).
 */
export type PermissionCode = `${string}.${string}`;

/**
 * Who may call a route (CLAUDE.md, Tenancy and security). Every route declares one: `public`
 * only for setup, pairing, sign-in and meta; every other route lists the permissions it needs.
 */
export type RouteAccess =
  { readonly public: true } | { readonly requires: readonly [PermissionCode, ...PermissionCode[]] };

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: RouteAccess;
  }
}

const PERMISSION_CODE = /^[a-z][a-z_]*\.[a-z][a-z_]*$/;

/** Runtime check of a route's `config.access`, since a JavaScript caller can bypass the type. */
export function isRouteAccess(value: unknown): value is RouteAccess {
  if (typeof value !== 'object' || value === null || Object.keys(value).length !== 1) return false;
  if ('public' in value) return value.public === true;
  if ('requires' in value) {
    const { requires } = value;
    return (
      Array.isArray(requires) &&
      requires.length > 0 &&
      requires.every((code) => typeof code === 'string' && PERMISSION_CODE.test(code))
    );
  }
  return false;
}

/** A registered route, as the route walk sees it. */
export type RouteRecord = {
  readonly method: string;
  readonly url: string;
  readonly access: unknown;
};

/**
 * Makes route access mandatory on `app` and on everything registered on it afterwards:
 * - registering a route without a valid `config.access` throws, so such a server never starts;
 * - each request is checked against its route's access before any handler runs.
 *
 * Call it before registering any route. It returns the routes registered from then on, for the
 * route-walk test.
 */
export function enforceRouteAccess(app: FastifyInstance): readonly RouteRecord[] {
  const routes: RouteRecord[] = [];

  app.addHook('onRoute', (route) => {
    const access: unknown = route.config?.access;
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) routes.push({ method, url: route.url, access });
    if (!isRouteAccess(access)) {
      throw new Error(
        `Route ${methods.join(',')} ${route.url} declares neither config.access.public nor config.access.requires`,
      );
    }
  });

  app.addHook('onRequest', (request, _reply, done) => {
    if (request.is404) {
      done();
      return;
    }
    const access: unknown = request.routeOptions.config.access;
    if (!isRouteAccess(access)) {
      done(new ApiError('INTERNAL', 500, 'The route declares no access'));
    } else if ('public' in access) {
      done();
    } else {
      // Device credentials and user sessions arrive with authentication (R0). Until then, no
      // protected route can be called at all.
      done(
        new ApiError('UNAUTHENTICATED', 401, 'A paired device and a signed-in user are required'),
      );
    }
  });

  return routes;
}
