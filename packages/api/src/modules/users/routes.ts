import {
  createUserRequest,
  errorResponse,
  IDEMPOTENCY_KEY_HEADER,
  idempotencyHeaders,
  permissionSetList,
  resetPasswordRequest,
  updateUserRequest,
  user,
  userList,
  userListQuery,
  userParams,
  userSessionParams,
  userStatusRequest,
} from '@motoservice/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ApiContext } from '../../options.ts';
import { callerOf } from '../../platform/access.ts';
import { answer } from './answers.ts';
import {
  createUser,
  endUserSession,
  getUser,
  listPermissionSets,
  listUsers,
  resetPassword,
  setUserActive,
  updateUser,
  type UsersContext,
} from './users.ts';

/** How a change to the owners is confirmed (docs/modules/users.md, decision 4). */
const CONFIRMED =
  "needs callerPassword, the caller's own: PASSWORD_CONFIRMATION_REQUIRED without it, WRONG_PASSWORD when it is wrong, and RATE_LIMITED after too many wrong ones, which count with those typed to change a password or to confirm a restore";

/**
 * Users (spec §9.1, docs/modules/users.md): the staff list and a user's card; adding a user with
 * a temporary password, editing their name, login and permission sets, resetting their password,
 * deactivating and reactivating them, and ending one of their sessions; and the permission sets a
 * user can be given. Only the owner preset holds users.manage, and the workshop always keeps an
 * active user with it.
 */
export const usersRoutes: FastifyPluginAsyncZod<ApiContext> = (app, context) => {
  const { db, clock } = context;
  const staff: UsersContext = { db, auth: context.auth, ownPassword: context.ownPassword };

  app.route({
    method: 'GET',
    url: '/users',
    config: { access: { requires: ['users.manage'] } },
    schema: {
      operationId: 'listUsers',
      summary: 'The staff, in name order',
      description:
        'Every active user, or every deactivated one with deactivated=true, with their permission sets, whether they still have a temporary password, and when they last signed in.',
      tags: ['users'],
      querystring: userListQuery,
      response: { 200: userList, default: errorResponse },
    },
    handler: (request) =>
      listUsers(db, callerOf(request).workshopId, request.query.deactivated === 'true'),
  });

  app.route({
    method: 'POST',
    url: '/users',
    config: { access: { requires: ['users.manage'] } },
    schema: {
      operationId: 'createUser',
      summary: 'Adds a user, with a temporary password',
      description: `The user is active, and must choose their own password as they first sign in: until then every route that is neither public nor needed to choose one answers them PASSWORD_CHANGE_REQUIRED. There are no invitations: the owner tells them the login and the temporary password. A login another user has, a deactivated one too, gets LOGIN_TAKEN, and a set that isn't the workshop's PERMISSION_SET_NOT_FOUND; nothing is saved then. Posts once per Idempotency-Key: a retry gets the user the first request added, as they are now, even with another password. Giving the new user the owner preset ${CONFIRMED}.`,
      tags: ['users'],
      headers: idempotencyHeaders,
      body: createUserRequest,
      response: { 201: user, default: errorResponse },
    },
    handler: async (request, reply) => {
      const card = answer(
        await createUser(
          staff,
          callerOf(request),
          request.headers[IDEMPOTENCY_KEY_HEADER],
          request.body,
          clock(),
        ),
        reply,
      );
      void reply.code(201);
      return card;
    },
  });

  app.route({
    method: 'GET',
    url: '/users/:userId',
    config: { access: { requires: ['users.manage'] } },
    schema: {
      operationId: 'getUser',
      summary: "A user's card",
      description:
        "A deactivated user too, with the sessions they have now. Another workshop's user is NOT_FOUND.",
      tags: ['users'],
      params: userParams,
      response: { 200: user, default: errorResponse },
    },
    handler: (request, reply) =>
      answer(getUser(staff, callerOf(request), request.params.userId, clock()), reply),
  });

  app.route({
    method: 'PATCH',
    url: '/users/:userId',
    config: { access: { requires: ['users.manage'] } },
    schema: {
      operationId: 'updateUser',
      summary: 'Changes the fields sent of a user: the name, the login and the permission sets',
      description: `A deactivated user too: renaming one frees their login. The version must be the one the client read, or the answer is CONFLICT. A login another user has gets LOGIN_TAKEN, and a set that isn't the workshop's PERMISSION_SET_NOT_FOUND. Taking the owner preset from the last active user who holds it gets LAST_OWNER. Giving the owner preset, taking it, or changing the login of a user who holds it ${CONFIRMED}. An edit that changes nothing answers the user as they are, with the same version. New sets apply from the user's next request, and a new login is the one to sign in with; their sessions go on.`,
      tags: ['users'],
      params: userParams,
      body: updateUserRequest,
      response: { 200: user, default: errorResponse },
    },
    handler: async (request, reply) =>
      answer(
        await updateUser(staff, callerOf(request), request.params.userId, request.body, clock()),
        reply,
      ),
  });

  app.route({
    method: 'POST',
    url: '/users/:userId/reset-password',
    config: { access: { requires: ['users.manage'] } },
    schema: {
      operationId: 'resetUserPassword',
      summary: 'Gives a user a new temporary password',
      description: `Every session of the user ends at once, on every device: they sign in with the new password, and must then choose their own. A deactivated user's password can be reset too. The caller's own is OWN_ACCOUNT: they change it with POST /auth/change-password. Resetting the password of a user who holds the owner preset ${CONFIRMED}. The version must be the one the client read, or the answer is CONFLICT; but when the user still has a temporary password and it is the one sent, as when a lost answer is retried, the answer is the user as they are, whatever the version, once any confirmation the reset needs has passed.`,
      tags: ['users'],
      params: userParams,
      body: resetPasswordRequest,
      response: { 200: user, default: errorResponse },
    },
    handler: async (request, reply) =>
      answer(
        await resetPassword(staff, callerOf(request), request.params.userId, request.body, clock()),
        reply,
      ),
  });

  app.route({
    method: 'POST',
    url: '/users/:userId/deactivate',
    config: { access: { requires: ['users.manage'] } },
    schema: {
      operationId: 'deactivateUser',
      summary: 'Deactivates a user',
      description: `Signing in then fails for them as for a wrong password, every session of theirs ends at once, and the pairing codes they asked for and nobody used expire. Nothing that names them is deleted, and they keep their permission sets, which grant nothing meanwhile. The caller's own account is OWN_ACCOUNT, and the last active user with the owner preset LAST_OWNER. The version must be the one the client read, or the answer is CONFLICT; a deactivated user is answered as they are, whatever the version. Deactivating a user who holds the owner preset ${CONFIRMED}.`,
      tags: ['users'],
      params: userParams,
      body: userStatusRequest,
      response: { 200: user, default: errorResponse },
    },
    handler: async (request, reply) =>
      answer(
        await setUserActive(
          staff,
          callerOf(request),
          request.params.userId,
          false,
          request.body,
          clock(),
        ),
        reply,
      ),
  });

  app.route({
    method: 'POST',
    url: '/users/:userId/reactivate',
    config: { access: { requires: ['users.manage'] } },
    schema: {
      operationId: 'reactivateUser',
      summary: 'Reactivates a user',
      description: `They sign in with their old password again; their old sessions stay ended. The version must be the one the client read, or the answer is CONFLICT; an active user is answered as they are, whatever the version. Reactivating a user who holds the owner preset ${CONFIRMED}.`,
      tags: ['users'],
      params: userParams,
      body: userStatusRequest,
      response: { 200: user, default: errorResponse },
    },
    handler: async (request, reply) =>
      answer(
        await setUserActive(
          staff,
          callerOf(request),
          request.params.userId,
          true,
          request.body,
          clock(),
        ),
        reply,
      ),
  });

  app.route({
    method: 'POST',
    url: '/users/:userId/sessions/:sessionId/end',
    config: { access: { requires: ['users.manage'] } },
    schema: {
      operationId: 'endUserSession',
      summary: "Ends one of a user's sessions, and answers their card",
      description:
        "The session's next request gets UNAUTHENTICATED. Its device stays paired, and anyone may sign in on it again. A session that has ended already is answered with the card as it is; one that isn't the user's is NOT_FOUND. Ending the caller's own session signs them out.",
      tags: ['users'],
      params: userSessionParams,
      response: { 200: user, default: errorResponse },
    },
    handler: (request, reply) =>
      answer(
        endUserSession(
          staff,
          callerOf(request),
          request.params.userId,
          request.params.sessionId,
          clock(),
        ),
        reply,
      ),
  });

  app.route({
    method: 'GET',
    url: '/permission-sets',
    config: { access: { requires: ['users.manage'] } },
    schema: {
      operationId: 'listPermissionSets',
      summary: 'The permission sets a user can be given',
      description:
        "The presets first, in the catalog's order, with the permissions the running release gives each; then the sets the workshop made, by name. Each lists the users who hold it.",
      tags: ['users'],
      response: { 200: permissionSetList, default: errorResponse },
    },
    handler: (request) => listPermissionSets(db, callerOf(request).workshopId),
  });

  return Promise.resolve();
};
