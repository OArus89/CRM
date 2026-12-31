import { errorResponse, setupRequest, setupResult, setupState } from '@motoservice/contracts';
import {
  canonicalTimeZone,
  isValidLogin,
  normalizeLogin,
  SETUP_CODE_GROUPS,
} from '@motoservice/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ApiContext } from '../../options.ts';
import { sessionOf } from '../../platform/auth/caller.ts';
import { codeMatches } from '../../platform/auth/codes.ts';
import {
  DEVICE_COOKIE,
  DEVICE_COOKIE_MAX_AGE_MS,
  SESSION_COOKIE,
  setCookie,
} from '../../platform/auth/credentials.ts';
import { addressKeyOf, GuessThrottle } from '../../platform/auth/throttle.ts';
import { ApiError } from '../../platform/errors.ts';
import { setUp, setupStage } from './set-up.ts';

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

function alreadySetUp(): ApiError {
  return new ApiError('ALREADY_SET_UP', 409, 'The server is set up already; sign in instead');
}

/**
 * Setting up a new server with its one-time setup code (AUTH-005, architecture §6, First run).
 * There is no other way to create a workshop or its first owner: no self-registration.
 */
export const setupRoutes: FastifyPluginAsyncZod<ApiContext> = (
  app,
  { db, clock, auth, setupCode },
) => {
  // Ten wrong codes a quarter of an hour from one address. A code has 60 random bits.
  const byAddress = new GuessThrottle(10, FIFTEEN_MINUTES_MS);
  // One setup at a time. Of two sent at once, such as by a double click, the later would replace
  // the earlier, and the browser could keep one's cookies and show the other's recovery code.
  let settingUp = false;

  app.route({
    method: 'GET',
    url: '/setup',
    config: { access: { public: true } },
    schema: {
      operationId: 'getSetup',
      summary: 'Whether the server still waits to be set up',
      description:
        'True until the server has a workshop and has heard from a device it paired since: the answer to a setup may never have reached its PC, which then sets the server up again.',
      tags: ['setup'],
      response: { 200: setupState, default: errorResponse },
    },
    handler: () => ({ needed: setupStage(db) !== 'done' }),
  });

  app.route({
    method: 'POST',
    url: '/setup',
    // Public, since nobody exists yet to sign in; the setup code stands in for a credential.
    config: { access: { public: true } },
    schema: {
      operationId: 'setUp',
      summary: 'Sets up a new server: its workshop, its owner, and the PC that sends this',
      description:
        'Takes the setup code that install.sh printed. The owner is signed in on this PC, which becomes the first paired device: a browser gets both credentials as cookies. A wrong code always gets INVALID_SETUP_CODE, and after too many an address gets RATE_LIMITED for a while. While another setup is being made, the answer is SETUP_IN_PROGRESS. Until a device reaches the server with its credential, a setup replaces the one before, as its answer may have been lost: the devices paired before are revoked. After that, the code is spent and the answer is ALREADY_SET_UP.',
      tags: ['setup'],
      body: setupRequest,
      response: { 200: setupResult, default: errorResponse },
    },
    handler: async (request, reply) => {
      const now = clock();
      if (setupStage(db) === 'done') throw alreadySetUp();
      const { code, workshop, owner, device } = request.body;
      const timezone = canonicalTimeZone(workshop.timezone);
      if (timezone === undefined) {
        throw new ApiError('VALIDATION_FAILED', 400, 'workshop.timezone names no IANA time zone');
      }
      if (!isValidLogin(owner.login)) {
        throw new ApiError(
          'VALIDATION_FAILED',
          400,
          'owner.login may hold only letters, digits and . _ - @, at most 64',
        );
      }

      // After the checks above, so that their answers can't tell whether the code was right.
      const addressKey = [addressKeyOf(request.ip)];
      const wait = byAddress.blockedFor(addressKey, now);
      if (wait > 0) {
        void reply.header('retry-after', String(Math.ceil(wait / 1000)));
        throw new ApiError('RATE_LIMITED', 429, 'Too many wrong setup codes; try again later');
      }
      // Counted as failed until it succeeds, so that attempts made at once count too.
      const attempt = byAddress.begin(addressKey, now);
      if (setupCode === undefined || !codeMatches(code, setupCode.code, SETUP_CODE_GROUPS)) {
        throw new ApiError('INVALID_SETUP_CODE', 401, 'Wrong setup code');
      }
      attempt.succeeded();
      if (settingUp) {
        throw new ApiError('SETUP_IN_PROGRESS', 409, 'Another setup is being made; try again soon');
      }
      settingUp = true;
      let result;
      try {
        result = await setUp(
          db,
          {
            workshop: { name: workshop.name, timezone },
            owner: { ...owner, login: normalizeLogin(owner.login) },
            device,
          },
          now,
          auth,
        );
      } finally {
        settingUp = false;
      }
      if (result.kind === 'already-set-up') throw alreadySetUp();

      // The code stays until a device reaches the server: the PC may never get this answer.
      request.log.info(
        result.replaced
          ? 'The server is set up again: no device had used the setup before'
          : 'The server is set up',
      );
      setCookie(reply, DEVICE_COOKIE, result.deviceCredential, DEVICE_COOKIE_MAX_AGE_MS);
      setCookie(reply, SESSION_COOKIE, result.sessionToken, result.caller.session.expiresAt - now);
      return { ...sessionOf(db, result.caller), recoveryCode: result.recoveryCode };
    },
  });

  return Promise.resolve();
};
