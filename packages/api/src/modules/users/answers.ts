import type { FastifyReply } from 'fastify';
import { retryAfterSeconds } from '../../platform/auth/own-password.ts';
import { ApiError } from '../../platform/errors.ts';
import type { Outcome, Refusal } from './users.ts';

/** The error a refusal of a use case of users answers. */
function refusalError(refusal: Refusal): ApiError {
  switch (refusal.kind) {
    case 'not-found':
      return new ApiError('NOT_FOUND', 404, 'No such user');
    case 'session-not-found':
      return new ApiError('NOT_FOUND', 404, 'The user has no such session');
    case 'conflict':
      return new ApiError('CONFLICT', 409, 'The user changed since it was read; read it again');
    case 'invalid-login':
      return new ApiError(
        'VALIDATION_FAILED',
        400,
        'login may hold only letters, digits and . _ - @, at most 64, with no spaces',
      );
    case 'blank-name':
      return new ApiError(
        'VALIDATION_FAILED',
        400,
        'displayName has nothing to see in it: a user needs a name',
      );
    case 'repeated-sets':
      return new ApiError('VALIDATION_FAILED', 400, 'permissionSetIds names a set more than once');
    case 'set-not-found':
      return new ApiError(
        'PERMISSION_SET_NOT_FOUND',
        422,
        "permissionSetIds names a set that isn't the workshop's: nothing was saved",
      );
    case 'login-taken':
      return new ApiError(
        'LOGIN_TAKEN',
        409,
        'Another user of the workshop, a deactivated one included, signs in with that login: nothing was saved',
      );
    case 'own-account':
      return new ApiError(
        'OWN_ACCOUNT',
        409,
        "Not for the caller's own account: change your own password with POST /auth/change-password",
      );
    case 'last-owner':
      return new ApiError(
        'LAST_OWNER',
        409,
        'The workshop would be left with no active user who holds the owner preset: nothing changed',
      );
    case 'confirmation-required':
      return new ApiError(
        'PASSWORD_CONFIRMATION_REQUIRED',
        403,
        "A change to the owners needs callerPassword, the caller's own password",
      );
    case 'wrong-password':
      return new ApiError('WRONG_PASSWORD', 403, 'The password is wrong');
    case 'rate-limited':
      return new ApiError('RATE_LIMITED', 429, 'Too many wrong passwords; try again later');
    case 'same-password':
      return new ApiError('SAME_PASSWORD', 422, 'The new password is the current one');
    case 'setup-required':
      return new ApiError(
        'SETUP_REQUIRED',
        409,
        'The server waits for its setup: the owner a new server made chooses a password by finishing it (POST /setup/finish)',
      );
    case 'signed-out':
      return new ApiError('UNAUTHENTICATED', 401, 'Sign in first');
    case 'password-change-required':
      return new ApiError(
        'PASSWORD_CHANGE_REQUIRED',
        403,
        'Choose a password of your own first: in place of a temporary one with POST /auth/change-password',
      );
    case 'forbidden':
      return new ApiError('FORBIDDEN', 403, 'Missing permission: users.manage');
  }
}

/**
 * What a use case of users did, or the error its refusal answers: after too many wrong passwords,
 * REPLY says in Retry-After when to try again.
 */
export function answer<T>(outcome: Outcome<T>, reply: FastifyReply): T {
  if (outcome.kind === 'done') return outcome.value;
  if (outcome.kind === 'rate-limited') {
    void reply.header('retry-after', retryAfterSeconds(outcome.retryAfterMs));
  }
  throw refusalError(outcome);
}
