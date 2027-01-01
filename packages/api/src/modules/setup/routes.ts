import {
  errorResponse,
  restoreStarted,
  SETUP_CODE_HEADER,
  setupBackups,
  setupRequest,
  setupRestoreRequest,
  setupResult,
  setupState,
  setupUploadHeaders,
  uploadedBackup,
} from '@motoservice/contracts';
import { newId } from '@motoservice/db';
import {
  canonicalTimeZone,
  isValidLogin,
  normalizeLogin,
  SETUP_CODE_GROUPS,
} from '@motoservice/domain';
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod';
import type { ApiContext, RestoreRequestOutcome } from '../../options.ts';
import { sessionOf } from '../../platform/auth/caller.ts';
import { codeMatches } from '../../platform/auth/codes.ts';
import {
  DEVICE_COOKIE,
  DEVICE_COOKIE_MAX_AGE_MS,
  SESSION_COOKIE,
  setCookie,
} from '../../platform/auth/credentials.ts';
import { hashToken, newToken } from '../../platform/auth/secrets.ts';
import { addressKeyOf, GuessThrottle } from '../../platform/auth/throttle.ts';
import { ApiError } from '../../platform/errors.ts';
import { receiveRefusal, restoreOf, restoreRefusal } from '../backups/answers.ts';
import { setUp, setupStage } from './set-up.ts';

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

function alreadySetUp(): ApiError {
  return new ApiError('ALREADY_SET_UP', 409, 'The server is set up already; sign in instead');
}

/** What a backup upload sends: the archive, as a download gets it (GET /backups/{name}/download). */
const BACKUP_MEDIA_TYPE = 'application/gzip';

function stillStarting(): ApiError {
  return new ApiError('INTERNAL', 503, 'The server is still starting');
}

/**
 * Setting up a new server with its one-time setup code (AUTH-005, architecture §6, First run).
 * There is no other way to create a workshop or its first owner: no self-registration. In place of
 * a setup, the code restores a backup, such as one of the server this one replaces; a server in
 * safe mode, whose database is damaged, makes a new code for that alone (architecture §15).
 */
export const setupRoutes: FastifyPluginAsyncZod<ApiContext> = (
  app,
  { db, clock, auth, setupCode, backups, safeMode },
) => {
  // Ten wrong codes a quarter of an hour from one address, setting up and restoring alike. A code
  // has 60 random bits.
  const byAddress = new GuessThrottle(10, FIFTEEN_MINUTES_MS);
  /** Lets CODE through when it is the setup code; turns it away, or a guess too many, otherwise. */
  const checkCode = (
    ip: string,
    reply: { header(name: string, value: string): unknown },
    code: string,
    now: number,
  ): void => {
    const addressKey = [addressKeyOf(ip)];
    const wait = byAddress.blockedFor(addressKey, now);
    if (wait > 0) {
      reply.header('retry-after', String(Math.ceil(wait / 1000)));
      throw new ApiError('RATE_LIMITED', 429, 'Too many wrong setup codes; try again later');
    }
    // Counted as failed until it succeeds, so that attempts made at once count too.
    const attempt = byAddress.begin(addressKey, now);
    if (setupCode === undefined || !codeMatches(code, setupCode.code, SETUP_CODE_GROUPS)) {
      throw new ApiError('INVALID_SETUP_CODE', 401, 'Wrong setup code');
    }
    attempt.succeeded();
  };
  // One setup at a time. Of two sent at once, such as by a double click, the later would replace
  // the earlier, and the browser could keep one's cookies and show the other's recovery code.
  let settingUp = false;
  // Nor a setup and a restore in its place at once, nor a setup once a restore is taken: either
  // would undo the other, the restore at the restart it asks for. While a backup is being checked,
  // it may yet be refused, so a second restore waits; once one is taken, it is under way.
  let restoring: 'checking' | 'taken' | null = null;

  app.route({
    method: 'GET',
    url: '/setup',
    config: { access: { public: true }, servedInSafeMode: true },
    schema: {
      operationId: 'getSetup',
      summary: 'Whether the server still waits to be set up, or runs in safe mode',
      description:
        "needed is true until the server has a workshop and has heard from a device it paired since: the answer to a setup may never have reached its PC, which then sets the server up again. safeMode is true when the server found its database damaged as it started: it then serves none of the workshop's data, and every route but this one, GET /setup/backups, POST /setup/backups, POST /setup/restore and GET /meta answers SAFE_MODE.",
      tags: ['setup'],
      response: { 200: setupState, default: errorResponse },
    },
    handler: () => ({ needed: setupStage(db) !== 'done', safeMode }),
  });

  app.route({
    method: 'GET',
    url: '/setup/backups',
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
      if (setupStage(db) === 'done') throw alreadySetUp();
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
    // Public, as setting up is: the setup code stands in for a credential.
    config: { access: { public: true }, servedInSafeMode: true },
    schema: {
      operationId: 'restoreAtSetup',
      summary: 'Restores a backup in place of a setup, or in safe mode',
      description:
        'In place of a setup, restores a backup that GET /setup/backups lists: one of the server this one replaces, copied into its backups folder, or, in safe mode, one made before the database was damaged. It takes the setup code, as POST /setup does: INVALID_SETUP_CODE, RATE_LIMITED, ALREADY_SET_UP once the server is set up, and SETUP_IN_PROGRESS while a setup is being made or another restore checked. Then, as POST /backups/{name}/restore: BACKUP_DAMAGED, BACKUP_BEFORE_SETUP, BACKUP_TOO_NEW, BACKUP_NO_SPACE, NOT_FOUND, and CONFLICT while a restore is under way. It answers, restarts and restores the backup. The PC that sends this becomes a device paired in the restored data: a browser gets its credential as a cookie, and signs in with an account of the backup.',
      tags: ['setup'],
      body: setupRestoreRequest,
      response: { 202: restoreStarted, default: errorResponse },
    },
    handler: async (request, reply) => {
      const now = clock();
      if (setupStage(db) === 'done') throw alreadySetUp();
      const { code, backup, device } = request.body;
      checkCode(request.ip, reply, code, now);
      const service = backups();
      if (service === undefined) throw stillStarting();
      if (settingUp) throw new ApiError('SETUP_IN_PROGRESS', 409, 'A setup is being made');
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
            name: device.name,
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
      // Taken, the restore stays in the way of a setup, which its restart would replace.
      restoring = 'taken';
      // As for a restore a user asks for: the server restarts once the answer is out.
      if (reply.raw.destroyed) service.restart();
      else reply.raw.once('close', () => service.restart());
      request.log.info(`The backup ${backup} is to be restored, as a PC asked with the setup code`);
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
      // Public, as restoring is: the setup code stands in for a credential.
      config: { access: { public: true }, servedInSafeMode: true },
      schema: {
        operationId: 'uploadSetupBackup',
        summary: 'Uploads a backup to restore in place of a setup, or in safe mode',
        description: `While the server waits for its setup or runs in safe mode (GET /setup): takes in a backup file from the PC, such as one downloaded from the server this one replaces (GET /backups/{name}/download), to restore with POST /setup/restore. The body is the file, as ${BACKUP_MEDIA_TYPE}, with its size in Content-Length; the setup code goes in the ${SETUP_CODE_HEADER} header. It takes the code as POST /setup/restore does: INVALID_SETUP_CODE, RATE_LIMITED, and ALREADY_SET_UP once the server is set up. The server checks the backup as a restore would: BACKUP_DAMAGED, BACKUP_BEFORE_SETUP, BACKUP_TOO_NEW, or BACKUP_NO_SPACE when the disk has too little room for it. Then it names the backup as the server that made it did. One of that name on the server already stays when it is the same file, and is replaced when it fails its check. Another that passes its check keeps its name: BACKUP_EXISTS. While a restore is under way, the answer is CONFLICT. A browser reads the answer only once it has sent the whole file, a refusal such as to a wrong code too: the server reads the rest of the file and drops it. It gives up on an upload that sends nothing for two minutes.`,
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
        const now = clock();
        if (setupStage(db) === 'done') throw alreadySetUp();
        checkCode(request.ip, reply, request.headers[SETUP_CODE_HEADER], now);
        const service = backups();
        if (service === undefined) throw stillStarting();
        const size = Number(request.headers['content-length']);
        if (!Number.isSafeInteger(size) || size < 0) {
          throw new ApiError('BAD_REQUEST', 411, 'An upload states its size in Content-Length');
        }
        const outcome = await service.receive(request.raw, size);
        if (outcome.kind !== 'received') throw receiveRefusal(outcome, request.log);
        request.log.info(
          `The backup ${outcome.backup.name} was uploaded, as a PC sent it with the setup code`,
        );
        return reply.code(201).send({ backup: outcome.backup });
      },
    });
    return Promise.resolve();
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
        'Takes the setup code that install.sh printed. The owner is signed in on this PC, which becomes the first paired device: a browser gets both credentials as cookies. A wrong code always gets INVALID_SETUP_CODE, and after too many an address gets RATE_LIMITED for a while. While another setup is being made, or a backup restored in place of one (POST /setup/restore), the answer is SETUP_IN_PROGRESS, as it is once such a restore is taken. Until a device reaches the server with its credential, a setup replaces the one before, as its answer may have been lost: the devices paired before are revoked. After that, the code is spent and the answer is ALREADY_SET_UP. A server in safe mode answers SAFE_MODE: it only restores a backup (POST /setup/restore).',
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
      checkCode(request.ip, reply, code, now);
      if (restoring !== null) {
        throw new ApiError(
          'SETUP_IN_PROGRESS',
          409,
          'A backup is being restored in place of a setup',
        );
      }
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
