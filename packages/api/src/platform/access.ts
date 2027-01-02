import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Authentication, Caller } from './auth/caller.ts';
import { DEVICE_HEADER, SESSION_HEADER } from './auth/credentials.ts';
import { ApiError } from './errors.ts';
import { isPermissionCode, type PermissionCode } from '@motoservice/domain';

export type { PermissionCode } from '@motoservice/domain';

/**
 * Who may call a route (CLAUDE.md, Tenancy and security). Every route declares one:
 * - `public` only for setup, pairing, sign-in, meta and the app download;
 * - `signedIn` for what any signed-in user may do, such as signing out;
 * - otherwise the permissions it needs, codes of the catalog (permissions.ts).
 */
export type RouteAccess =
  | { readonly public: true }
  | { readonly signedIn: true }
  | { readonly requires: readonly [PermissionCode, ...PermissionCode[]] };

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: RouteAccess;
    /**
     * Whether a route under /api/ answers while the server runs in safe mode (architecture §15):
     * only meta, whether the server waits for its setup and the backups it could restore, for
     * everyone (true), and, for browsers only, signing in and what restores a backup ('browsers').
     * The others, and those for browsers to a request with the app's credentials in headers, answer
     * SAFE_MODE (safeModeGate).
     */
    servedInSafeMode?: boolean | 'browsers';
    /**
     * Whether a protected route answers a user who must choose a new password first: one with the
     * temporary password the owner gave them (docs/modules/users.md), or the owner a new server
     * makes (architecture §6, First run). Only what choosing one needs: the session, signing out,
     * changing the password, and finishing the setup or restoring a backup in its place. The others
     * answer PASSWORD_CHANGE_REQUIRED.
     */
    servedBeforePasswordChange?: boolean;
  }
  interface FastifyRequest {
    /** Who called a protected route, once the access check let them through; null on others. */
    caller: Caller | null;
  }
}

/** Runtime check of a route's `config.access`, since a JavaScript caller can bypass the type. */
export function isRouteAccess(value: unknown): value is RouteAccess {
  if (typeof value !== 'object' || value === null || Object.keys(value).length !== 1) return false;
  if ('public' in value) return value.public === true;
  if ('signedIn' in value) return value.signedIn === true;
  if ('requires' in value) {
    const { requires } = value;
    return (
      Array.isArray(requires) &&
      requires.length > 0 &&
      requires.every((code) => typeof code === 'string' && isPermissionCode(code))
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
 * - each request is checked against its route's access before any handler runs: a protected
 *   route needs a paired device and a signed-in user (401 otherwise); a user who must choose a new
 *   password reaches only the routes servedBeforePasswordChange (403 PASSWORD_CHANGE_REQUIRED
 *   otherwise); and the user needs every permission the route lists (403 FORBIDDEN otherwise).
 *
 * A server without AUTHENTICATE, such as the plain-HTTP bootstrap server, serves only public
 * routes: registering any other throws.
 *
 * Call it before registering any route. It returns the routes registered from then on, for the
 * route-walk test.
 */
export function enforceRouteAccess(
  app: FastifyInstance,
  authenticate?: (request: FastifyRequest) => Authentication,
): readonly RouteRecord[] {
  const routes: RouteRecord[] = [];
  app.decorateRequest('caller', null);

  app.addHook('onRoute', (route) => {
    const access: unknown = route.config?.access;
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) routes.push({ method, url: route.url, access });
    if (!isRouteAccess(access)) {
      throw new Error(
        `Route ${methods.join(',')} ${route.url} declares none of config.access.public, signedIn or requires with codes of the catalog`,
      );
    }
    if (authenticate === undefined && !('public' in access)) {
      throw new Error(
        `Route ${methods.join(',')} ${route.url} is not public, and this server serves only public routes`,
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
      return;
    }
    if ('public' in access) {
      done();
      return;
    }
    // A route that isn't public exists only where there is AUTHENTICATE (onRoute above).
    const authentication = authenticate?.(request) ?? { kind: 'unpaired' };
    if (authentication.kind === 'unpaired') {
      done(new ApiError('DEVICE_NOT_PAIRED', 401, 'This device is not paired with the server'));
      return;
    }
    if (authentication.kind === 'signed-out') {
      done(new ApiError('UNAUTHENTICATED', 401, 'Sign in first'));
      return;
    }
    const { caller } = authentication;
    if (
      caller.mustChangePassword &&
      request.routeOptions.config.servedBeforePasswordChange !== true
    ) {
      done(
        new ApiError(
          'PASSWORD_CHANGE_REQUIRED',
          403,
          'Choose a password of your own first: in place of a temporary one with POST /auth/change-password, or of the default one of a new server by finishing its setup (POST /setup/finish)',
        ),
      );
      return;
    }
    const missing =
      'requires' in access ? access.requires.filter((code) => !caller.permissions.has(code)) : [];
    if (missing.length > 0) {
      done(new ApiError('FORBIDDEN', 403, `Missing permission: ${missing.join(', ')}`));
      return;
    }
    request.caller = caller;
    done();
  });

  return routes;
}

/**
 * Makes every route under /api/ that isn't servedInSafeMode answer 503 SAFE_MODE, before its access
 * check: a server in safe mode has an empty database (architecture §15), which holds only the
 * owner it made with the default password. So a phone would read DEVICE_NOT_PAIRED there as its
 * pairing revoked: every request with the app's credentials in headers gets SAFE_MODE, but those
 * to meta, to whether the server waits for its setup and to the backups it could restore. A
 * browser signs in there as admin to restore a backup. The web UI and the app download stay. Call it before enforceRouteAccess, so
 * that it runs first.
 */
export function safeModeGate(app: FastifyInstance): void {
  app.addHook('onRequest', (request, _reply, done) => {
    const url = request.routeOptions.url;
    const served = request.routeOptions.config.servedInSafeMode;
    if (
      request.is404 ||
      url === undefined ||
      !url.startsWith('/api/') ||
      served === true ||
      (served === 'browsers' &&
        request.headers[DEVICE_HEADER] === undefined &&
        request.headers[SESSION_HEADER] === undefined)
    ) {
      done();
      return;
    }
    done(
      new ApiError(
        'SAFE_MODE',
        503,
        'The server runs in safe mode: it found its database damaged, and only restores a backup, which a PC signed in as admin asks for (POST /setup/restore)',
      ),
    );
  });
}

/** The caller of a protected route, which the access check has let through. */
export function callerOf(request: FastifyRequest): Caller {
  if (request.caller === null) {
    throw new ApiError('INTERNAL', 500, 'The route is not protected, so it has no caller');
  }
  return request.caller;
}
