import {
  changePasswordRequest,
  errorResponse,
  IDEMPOTENCY_KEY_HEADER,
  idempotencyHeaders,
  session,
  signInRequest,
  signInResult,
} from '@motoservice/contracts';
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
import { deviceNameOf } from '../../platform/auth/device-name.ts';
import { addressKeyOf, GuessThrottle } from '../../platform/auth/throttle.ts';
import { ApiError } from '../../platform/errors.ts';
import { answer } from '../users/answers.ts';
import { changeOwnPassword } from '../users/users.ts';

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

/** Sign-in and sign-out, and changing one's own password (AUTH-001, architecture §10). */
export const authRoutes: FastifyPluginAsyncZod<ApiContext> = (app, context) => {
  const { db, clock, auth } = context;
  // Five wrong passwords a quarter of an hour on one device, twenty from one address.
  const byDevice = new GuessThrottle(5, FIFTEEN_MINUTES_MS);
  const byAddress = new GuessThrottle(20, FIFTEEN_MINUTES_MS);
  prepareSignIn();

  app.route({
    method: 'POST',
    url: '/auth/sign-in',
    // Public, since no one is signed in yet; the handler requires the app's phone to be paired.
    // In safe mode, a browser signs in as the owner the empty database holds, to restore a backup.
    config: { access: { public: true }, servedInSafeMode: 'browsers' },
    schema: {
      operationId: 'signIn',
      summary: 'Signs a user in, and pairs a browser that is not paired yet as a PC',
      description:
        "A browser that carries no credential of a paired device, or that of a revoked one, becomes a paired PC as its user signs in: it gets its new device credential as a cookie, with the session's, and the owner sees it among the devices under a name made of its browser and system, such as Chrome · Windows. The app's phone must be paired already (POST /devices/pair): a request with credentials in headers and no paired device gets DEVICE_NOT_PAIRED. A wrong password, an unknown login and a deactivated user get the same INVALID_CREDENTIALS. After too many failures, a device or an address gets RATE_LIMITED for a while; the failures of browsers that are not paired count apart from those of paired devices at the same address. A sign-in on a paired device ends the session whose token the request carries, if any.",
      tags: ['auth'],
      body: signInRequest,
      response: { 200: signInResult, default: errorResponse },
    },
    handler: async (request, reply) => {
      const now = clock();
      const credentials = credentialsOf(request);
      const device = pairedDevice(db, credentials.device);
      // A browser pairs by signing in (architecture §7.3); the app's phone, with the owner's code.
      if (device === undefined && credentials.inHeaders) {
        throw new ApiError('DEVICE_NOT_PAIRED', 401, 'Pair the phone before signing in');
      }
      // A browser that isn't paired has only its address to be counted by, apart from the paired
      // devices there: anyone may try from it, and their failures never lock the workshop's own
      // devices out, as they would behind a proxy, where everyone shares its address.
      const deviceKey = device === undefined ? [] : [device.id];
      const addressKey = [
        device === undefined ? `unpaired ${addressKeyOf(request.ip)}` : addressKeyOf(request.ip),
      ];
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
      const place =
        device === undefined
          ? { kind: 'new-pc' as const, name: deviceNameOf(request.headers['user-agent']) }
          : { kind: 'paired' as const, device };
      const result = await signIn(db, place, request.body, now, auth, credentials.session);
      if (result.kind === 'refused') {
        throw new ApiError('INVALID_CREDENTIALS', 401, 'Wrong login or password');
      }
      for (const attempt of attempts) attempt.succeeded();
      if (credentials.inHeaders) return { ...sessionOf(db, result.caller), token: result.token };
      setCookie(reply, SESSION_COOKIE, result.token, result.caller.session.expiresAt - now);
      // The credential of the PC the sign-in paired; or the paired one's again, since a browser
      // keeps a cookie at most 400 days, so that each sign-in starts it anew.
      const deviceCredential = result.deviceCredential ?? credentials.device;
      if (deviceCredential !== undefined) {
        setCookie(reply, DEVICE_COOKIE, deviceCredential, DEVICE_COOKIE_MAX_AGE_MS);
      }
      if (result.deviceCredential !== undefined) {
        request.log.info(
          { deviceId: result.caller.device.id, kind: 'pc' },
          'A device is paired, as its user signed in',
        );
      }
      return sessionOf(db, result.caller);
    },
  });

  app.route({
    method: 'POST',
    url: '/auth/sign-out',
    config: {
      access: { signedIn: true },
      servedInSafeMode: 'browsers',
      servedBeforePasswordChange: true,
    },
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
    config: {
      access: { signedIn: true },
      servedInSafeMode: 'browsers',
      servedBeforePasswordChange: true,
    },
    schema: {
      operationId: 'getSession',
      summary: 'Who is signed in, and what they may do',
      tags: ['auth'],
      response: { 200: session, default: errorResponse },
    },
    handler: (request) => sessionOf(db, callerOf(request)),
  });

  app.route({
    method: 'POST',
    url: '/auth/change-password',
    // For every signed-in user, above all one with a temporary password, who must change it first.
    // Not in safe mode, whose empty database holds only the owner it made.
    config: { access: { signedIn: true }, servedBeforePasswordChange: true },
    schema: {
      operationId: 'changePassword',
      summary: "Changes the caller's own password",
      description:
        "For any signed-in user, one with a temporary password included: the password as it is and the new one. A wrong current password gets WRONG_PASSWORD, and too many wrong ones RATE_LIMITED, counted with those typed to confirm a change to the owners or a restore; the current password again gets SAME_PASSWORD. The user's other sessions end, and this one goes on; no device is unpaired. The answer is the session, which no longer requires a password change. Posts once per Idempotency-Key, which is the user's: a retry after a lost answer gets the session as it is now, whatever the passwords, and the same key from another user, as on a shared PC, gets IDEMPOTENCY_KEY_REUSED. While the server waits for its setup, the answer is SETUP_REQUIRED: the owner a new server made chooses a password by finishing it (POST /setup/finish). A server in safe mode answers SAFE_MODE.",
      tags: ['auth'],
      headers: idempotencyHeaders,
      body: changePasswordRequest,
      response: { 200: session, default: errorResponse },
    },
    handler: async (request, reply) =>
      answer(
        await changeOwnPassword(
          { db, auth, ownPassword: context.ownPassword },
          callerOf(request),
          request.headers[IDEMPOTENCY_KEY_HEADER],
          request.body,
          clock(),
        ),
        reply,
      ),
  });

  return Promise.resolve();
};
