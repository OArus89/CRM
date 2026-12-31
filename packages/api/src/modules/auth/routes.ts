import { errorResponse, session, signInRequest, signInResult } from '@motoservice/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ApiContext } from '../../options.ts';
import { callerOf } from '../../platform/access.ts';
import {
  pairedDevice,
  prepareSignIn,
  sessionOf,
  signIn,
  signOut,
} from '../../platform/auth/caller.ts';
import {
  clearCookie,
  credentialsOf,
  DEVICE_COOKIE,
  DEVICE_COOKIE_MAX_AGE_MS,
  SESSION_COOKIE,
  setCookie,
} from '../../platform/auth/credentials.ts';
import { addressKeyOf, GuessThrottle } from '../../platform/auth/throttle.ts';
import { ApiError } from '../../platform/errors.ts';

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

/** Sign-in and sign-out (AUTH-001, architecture §10). */
export const authRoutes: FastifyPluginAsyncZod<ApiContext> = (app, { db, clock, auth }) => {
  // Five wrong passwords a quarter of an hour on one device, twenty from one address.
  const byDevice = new GuessThrottle(5, FIFTEEN_MINUTES_MS);
  const byAddress = new GuessThrottle(20, FIFTEEN_MINUTES_MS);
  prepareSignIn();

  app.route({
    method: 'POST',
    url: '/auth/sign-in',
    // Public, since no one is signed in yet; the handler requires a paired device itself.
    config: { access: { public: true } },
    schema: {
      operationId: 'signIn',
      summary: 'Signs a user in on a paired device',
      description:
        'A wrong password, an unknown login and a deactivated user get the same INVALID_CREDENTIALS. After too many failures, a device or an address gets RATE_LIMITED for a while. A sign-in ends the session whose token the request carries, if any.',
      tags: ['auth'],
      body: signInRequest,
      response: { 200: signInResult, default: errorResponse },
    },
    handler: async (request, reply) => {
      const now = clock();
      const credentials = credentialsOf(request);
      const device = pairedDevice(db, credentials.device);
      if (device === undefined) {
        throw new ApiError('DEVICE_NOT_PAIRED', 401, 'Sign in on a paired device');
      }
      const deviceKey = [device.id];
      const addressKey = [addressKeyOf(request.ip)];
      const wait = Math.max(
        byDevice.blockedFor(deviceKey, now),
        byAddress.blockedFor(addressKey, now),
      );
      if (wait > 0) {
        void reply.header('retry-after', String(Math.ceil(wait / 1000)));
        throw new ApiError('RATE_LIMITED', 429, 'Too many failed sign-ins; try again later');
      }
      // Counted as failed until it succeeds, so that attempts made at once count too.
      const attempts = [byDevice.begin(deviceKey, now), byAddress.begin(addressKey, now)];
      const result = await signIn(db, device, request.body, now, auth, credentials.session);
      if (result.kind === 'refused') {
        throw new ApiError('INVALID_CREDENTIALS', 401, 'Wrong login or password');
      }
      for (const attempt of attempts) attempt.succeeded();
      if (credentials.inHeaders) return { ...sessionOf(db, result.caller), token: result.token };
      setCookie(reply, SESSION_COOKIE, result.token, result.caller.session.expiresAt - now);
      // A browser keeps a cookie at most 400 days, so each sign-in starts the device's anew.
      if (credentials.device !== undefined) {
        setCookie(reply, DEVICE_COOKIE, credentials.device, DEVICE_COOKIE_MAX_AGE_MS);
      }
      return sessionOf(db, result.caller);
    },
  });

  app.route({
    method: 'POST',
    url: '/auth/sign-out',
    config: { access: { signedIn: true } },
    schema: {
      operationId: 'signOut',
      summary: 'Ends the session',
      tags: ['auth'],
      response: { 204: z.undefined().describe('Signed out'), default: errorResponse },
    },
    handler: (request, reply) => {
      signOut(db, callerOf(request), clock());
      if (!credentialsOf(request).inHeaders) clearCookie(reply, SESSION_COOKIE);
      void reply.code(204).send();
    },
  });

  app.route({
    method: 'GET',
    url: '/auth/session',
    config: { access: { signedIn: true } },
    schema: {
      operationId: 'getSession',
      summary: 'Who is signed in, and what they may do',
      tags: ['auth'],
      response: { 200: session, default: errorResponse },
    },
    handler: (request) => sessionOf(db, callerOf(request)),
  });

  return Promise.resolve();
};
