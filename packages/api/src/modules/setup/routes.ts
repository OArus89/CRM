import {
  errorResponse,
  restoreStarted,
  session,
  setupBackups,
  setupFinishRequest,
  setupRequest,
  setupRestoreRequest,
  setupResult,
  setupState,
  setupUploadHeaders,
  uploadedBackup,
} from '@motoservice/contracts';
import { newId } from '@motoservice/db';
import { canonicalTimeZone, isValidLogin, normalizeLogin } from '@motoservice/domain';
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod';
import type { ApiContext, RestoreRequestOutcome } from '../../options.ts';
import { callerOf } from '../../platform/access.ts';
import { sessionOf } from '../../platform/auth/caller.ts';
import {
  DEVICE_COOKIE,
  DEVICE_COOKIE_MAX_AGE_MS,
  setCookie,
} from '../../platform/auth/credentials.ts';
import { deviceNameOf } from '../../platform/auth/device-name.ts';
import { hashToken, newToken } from '../../platform/auth/secrets.ts';
import { ApiError } from '../../platform/errors.ts';
import { receiveRefusal, restoreOf, restoreRefusal } from '../backups/answers.ts';
import { finishSetup, setupStage } from './set-up.ts';

function alreadySetUp(): ApiError {
  return new ApiError('ALREADY_SET_UP', 409, 'The server is set up already; sign in instead');
}

/** What a backup upload sends: the archive, as a download gets it (GET /backups/{name}/download). */
const BACKUP_MEDIA_TYPE = 'application/gzip';

function stillStarting(): ApiError {
  return new ApiError('INTERNAL', 503, 'The server is still starting');
}

/**
 * What a route that restores a backup in place of a setup declares: the owner the server made
 * reaches it before choosing a password, and, in safe mode, a browser signed in on the empty
 * database does (architecture §15).
 */
const RESTORING_AT_SETUP = {
  access: { requires: ['backups.restore'] },
  servedInSafeMode: 'browsers',
  servedBeforePasswordChange: true,
} as const;

/**
 * The setup of a new server (AUTH-005, architecture §6, First run). The server sets itself up at
 * its first start, with the owner admin, whose password is admin (createDefaultSetup); signed in
 * as admin, the owner finishes the setup, choosing a password. There is no other way to create a
 * workshop or its first owner: no self-registration. In place of finishing it, the owner restores
 * a backup, such as one of the server this one replaces; a server in safe mode, whose database is
 * damaged, runs on an empty one that holds such an owner, for that alone (architecture §15).
 */
export const setupRoutes: FastifyPluginAsyncZod<ApiContext> = (
  app,
  { db, clock, backups, safeMode },
) => {
  /** Whether the server still waits for its setup: nobody chose a password, or it is in safe mode. */
  const waitsForSetup = (): boolean => safeMode || setupStage(db) === 'needed';
  // One finish at a time: of two sent at once, such as by a double click, the later fails.
  let finishing = false;
  // Nor finishing the setup and restoring in its place at once, nor finishing it once a restore is
  // taken: either would undo the other, the restore at the restart it asks for. While a backup is
  // being checked, it may yet be refused, so a second restore waits; once one is taken, it is
  // under way.
  let restoring: 'checking' | 'taken' | null = null;

  app.route({
    method: 'GET',
    url: '/setup',
    config: { access: { public: true }, servedInSafeMode: true },
    schema: {
      operationId: 'getSetup',
      summary: 'Whether the server still waits for its setup, or runs in safe mode',
      description:
        "needed is true until the setup is finished: a new server holds only the owner admin, whose password is admin, until that owner finishes the setup (POST /setup/finish). Once finished, it stays false, even when every user's password is a temporary one since, as after the owner reset them or a restore brought such passwords back. safeMode is true when the server found its database damaged as it started: it then serves none of the workshop's data, and every route answers SAFE_MODE but this one, GET /meta and GET /setup/backups, and, to a browser, signing in as admin and what restores a backup.",
      tags: ['setup'],
      response: { 200: setupState, default: errorResponse },
    },
    handler: () => ({ needed: waitsForSetup(), safeMode }),
  });

  app.route({
    method: 'POST',
    url: '/setup/finish',
    config: { access: { signedIn: true }, servedBeforePasswordChange: true },
    schema: {
      operationId: 'finishSetup',
      summary: 'Finishes the setup: the owner chooses a password, and names the workshop',
      description:
        "For the owner a new server made, signed in as admin with the password admin: the new password, in place of that one, and the workshop's name and time zone, the owner's name and the login they keep. The owner stays signed in on this PC, and their other sessions end, since the default password opened them. Once the setup is finished, the answer is ALREADY_SET_UP, also to a user with a temporary password the owner gave them, who changes it with POST /auth/change-password. Before then, a user who may not manage users (users.manage), who is no owner, gets FORBIDDEN. A login another user has gets CONFLICT. While a backup is being restored in place of the setup (POST /setup/restore), or another request finishes it, the answer is SETUP_IN_PROGRESS. A server in safe mode answers SAFE_MODE: it only restores a backup.",
      tags: ['setup'],
      body: setupFinishRequest,
      response: { 200: session, default: errorResponse },
    },
    handler: async (request) => {
      const now = clock();
      const caller = callerOf(request);
      const { workshop, owner } = request.body;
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
      if (setupStage(db) === 'done' || !caller.mustChangePassword) throw alreadySetUp();
      if (restoring !== null) {
        throw new ApiError(
          'SETUP_IN_PROGRESS',
          409,
          'A backup is being restored in place of the setup',
        );
      }
      if (finishing) {
        throw new ApiError('SETUP_IN_PROGRESS', 409, 'The setup is being finished; try again soon');
      }
      finishing = true;
      let result;
      try {
        result = await finishSetup(
          db,
          caller,
          {
            workshop: { name: workshop.name, timezone },
            owner: { ...owner, login: normalizeLogin(owner.login) },
          },
          now,
        );
      } finally {
        finishing = false;
      }
      if (result.kind === 'already-set-up') throw alreadySetUp();
      if (result.kind === 'forbidden') {
        throw new ApiError('FORBIDDEN', 403, 'Missing permission: users.manage');
      }
      if (result.kind === 'login-taken') {
        throw new ApiError('CONFLICT', 409, 'Another user signs in with that login');
      }
      request.log.info('The setup is finished: the owner chose a password');
      return sessionOf(db, result.caller);
    },
  });

  app.route({
    method: 'GET',
    url: '/setup/backups',
    // Public, as the setup's state is. Anyone may sign in as admin meanwhile, so a session would
    // guard nothing; and a page that asked for a restore waits on this list with the device cookie
    // the restore gave it, which the server doesn't know should the restore fail (architecture §15).
    config: { access: { public: true }, servedInSafeMode: true },
    schema: {
      operationId: 'listSetupBackups',
      summary: 'The backups a server can restore in place of its setup, or in safe mode',
      description:
        'While the server waits for its setup or runs in safe mode (GET /setup): the backups in its backups folder, the newest first, and what came of the latest restore. Once it is set up, the answer is ALREADY_SET_UP, and GET /backups lists them to whoever may see them.',
      tags: ['setup'],
      response: { 200: setupBackups, default: errorResponse },
    },
    handler: async () => {
      if (!waitsForSetup()) throw alreadySetUp();
      const service = backups();
      if (service === undefined) throw stillStarting();
      const { lastRestore } = service.status();
      return {
        backups: [...(await service.list())],
        lastRestore: lastRestore === null ? null : restoreOf(lastRestore),
      };
    },
  });

  app.route({
    method: 'POST',
    url: '/setup/restore',
    config: RESTORING_AT_SETUP,
    schema: {
      operationId: 'restoreAtSetup',
      summary: 'Restores a backup in place of a setup, or in safe mode',
      description:
        'In place of finishing the setup, the owner signed in as admin restores a backup that GET /setup/backups lists: one of the server this one replaces, copied into its backups folder, or, in safe mode, one made before the database was damaged. ALREADY_SET_UP once the server is set up, and SETUP_IN_PROGRESS while the setup is being finished or another restore checked. Then, as POST /backups/{name}/restore: BACKUP_DAMAGED, BACKUP_BEFORE_SETUP, BACKUP_TOO_NEW, BACKUP_NO_SPACE, NOT_FOUND, and CONFLICT while a restore is under way. It answers, restarts and restores the backup. The PC that sends this becomes a device paired in the restored data: a browser gets its credential as a cookie, and signs in with an account of the backup.',
      tags: ['setup'],
      body: setupRestoreRequest,
      response: { 202: restoreStarted, default: errorResponse },
    },
    handler: async (request, reply) => {
      const now = clock();
      if (!waitsForSetup()) throw alreadySetUp();
      const { backup, device } = request.body;
      const service = backups();
      if (service === undefined) throw stillStarting();
      if (finishing) throw new ApiError('SETUP_IN_PROGRESS', 409, 'The setup is being finished');
      if (restoring === 'checking') {
        throw new ApiError('SETUP_IN_PROGRESS', 409, 'Another backup is being checked');
      }
      if (restoring === 'taken') throw new ApiError('CONFLICT', 409, 'A restore is under way');
      restoring = 'checking';
      const credential = newToken();
      let outcome: RestoreRequestOutcome;
      try {
        outcome = await service.requestRestore(backup, {
          requestedBy: null,
          newDevice: {
            id: newId(now),
            kind: 'pc',
            name: device?.name ?? deviceNameOf(request.headers['user-agent']),
            credentialHash: hashToken(credential),
            lastSeenAt: null,
            createdAt: now,
          },
        });
      } catch (error) {
        restoring = null;
        throw error;
      }
      if (outcome.kind !== 'requested') {
        restoring = null;
        throw restoreRefusal(outcome, request.log);
      }
      // Taken, the restore stays in the way of finishing the setup, which its restart would undo.
      restoring = 'taken';
      // As for a restore a user asks for: the server restarts once the answer is out.
      if (reply.raw.destroyed) service.restart();
      else reply.raw.once('close', () => service.restart());
      request.log.info(
        `The backup ${backup} is to be restored, as the owner asked in place of the setup`,
      );
      setCookie(reply, DEVICE_COOKIE, credential, DEVICE_COOKIE_MAX_AGE_MS);
      return reply.code(202).send({ restarting: true });
    },
  });

  // In a scope of its own, so that no other route reads a body of this type.
  void app.register((scope) => {
    const uploads = scope.withTypeProvider<ZodTypeProvider>();
    // The route reads the file itself, as it arrives, rather than have it read whole first.
    uploads.addContentTypeParser(BACKUP_MEDIA_TYPE, (_request, _payload, done) => {
      done(null);
    });
    uploads.route({
      method: 'POST',
      url: '/setup/backups',
      config: RESTORING_AT_SETUP,
      schema: {
        operationId: 'uploadSetupBackup',
        summary: 'Uploads a backup to restore in place of a setup, or in safe mode',
        description: `While the server waits for its setup or runs in safe mode (GET /setup), the owner signed in as admin sends a backup file from the PC, such as one downloaded from the server this one replaces (GET /backups/{name}/download), to restore with POST /setup/restore. The body is the file, as ${BACKUP_MEDIA_TYPE}, with its size in Content-Length. Once the server is set up, the answer is ALREADY_SET_UP. The server checks the backup as a restore would: BACKUP_DAMAGED, BACKUP_BEFORE_SETUP, BACKUP_TOO_NEW, or BACKUP_NO_SPACE when the disk has too little room for it. Then it names the backup as the server that made it did. One of that name on the server already stays when it is the same file, and is replaced when it fails its check. Another that passes its check keeps its name: BACKUP_EXISTS. While a restore is under way, the answer is CONFLICT. A browser reads the answer only once it has sent the whole file, a refusal too: the server reads the rest of the file and drops it. It gives up on an upload that sends nothing for two minutes.`,
        tags: ['setup'],
        consumes: [BACKUP_MEDIA_TYPE],
        headers: setupUploadHeaders,
        response: { 201: uploadedBackup, default: errorResponse },
      },
      // A browser reads the answer only once it has sent the whole file, and Node reads and drops
      // the rest only of a request nobody started reading. Whatever the answer, the rest of the
      // file is read, so that the answer reaches the PC rather than leave it waiting.
      onSend: async (request, _reply, payload) => {
        if (!request.raw.readableEnded) request.raw.resume();
        return payload;
      },
      handler: async (request, reply) => {
        if (!waitsForSetup()) throw alreadySetUp();
        const service = backups();
        if (service === undefined) throw stillStarting();
        const size = Number(request.headers['content-length']);
        if (!Number.isSafeInteger(size) || size < 0) {
          throw new ApiError('BAD_REQUEST', 411, 'An upload states its size in Content-Length');
        }
        const outcome = await service.receive(request.raw, size);
        if (outcome.kind !== 'received') throw receiveRefusal(outcome, request.log);
        request.log.info(
          `The backup ${outcome.backup.name} was uploaded, to restore in place of the setup`,
        );
        return reply.code(201).send({ backup: outcome.backup });
      },
    });
    return Promise.resolve();
  });

  app.route({
    method: 'POST',
    url: '/setup',
    // Public, as it was when a setup code stood in for a credential.
    config: { access: { public: true } },
    schema: {
      operationId: 'setUp',
      summary: 'Set up a new server with a setup code; now always refused',
      description:
        'Servers no longer make a setup code: a new server sets itself up at its first start, with the owner admin, whose password is admin, and that owner finishes the setup with POST /setup/finish. So this answers ALREADY_SET_UP to every request its schema accepts.',
      deprecated: true,
      tags: ['setup'],
      body: setupRequest,
      response: { 200: setupResult, default: errorResponse },
    },
    handler: () => {
      throw new ApiError(
        'ALREADY_SET_UP',
        409,
        'The server sets itself up at its first start: sign in as admin, with the password admin, and finish the setup (POST /setup/finish)',
      );
    },
  });

  return Promise.resolve();
};
