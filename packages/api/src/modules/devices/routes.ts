import {
  device,
  deviceList,
  deviceParams,
  errorResponse,
  pairingCode,
  pairingCodeRequest,
  pairRequest,
  pairResult,
  revokeDeviceRequest,
} from '@motoservice/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ApiContext } from '../../options.ts';
import { callerOf } from '../../platform/access.ts';
import {
  DEVICE_COOKIE,
  DEVICE_COOKIE_MAX_AGE_MS,
  setCookie,
} from '../../platform/auth/credentials.ts';
import { addressKeyOf, GuessThrottle } from '../../platform/auth/throttle.ts';
import { ApiError } from '../../platform/errors.ts';
import { issuePairingCode, listDevices, pairDevice, revokeDevice } from './devices.ts';

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

/**
 * Devices (architecture §7.3–7.5): one-time codes that pair a new PC or phone, pairing with one,
 * and the list of devices, where the owner revokes one.
 */
export const devicesRoutes: FastifyPluginAsyncZod<ApiContext> = (app, { db, clock, pairing }) => {
  // Ten wrong codes a quarter of an hour from one address. A code has 40 random bits, lives ten
  // minutes and works once.
  const byAddress = new GuessThrottle(10, FIFTEEN_MINUTES_MS);

  app.route({
    method: 'POST',
    url: '/devices/pairing-codes',
    config: { access: { requires: ['devices.manage'] } },
    schema: {
      operationId: 'createPairingCode',
      summary: 'A one-time code that pairs a new phone, or a PC',
      description:
        "The code works once, for a device of its kind, for ten minutes. A new code replaces the caller's unused one for the same kind. A phone scans it in qrText. A PC needs none, since signing in on it pairs it (POST /auth/sign-in); a code for a PC still works when typed in (POST /devices/pair), for the clients made before that.",
      tags: ['devices'],
      body: pairingCodeRequest,
      response: { 200: pairingCode, default: errorResponse },
    },
    handler: (request) => {
      const info = pairing();
      if (info === undefined) throw new ApiError('INTERNAL', 503, 'The server is still starting');
      const { kind } = request.body;
      const { code, expiresAt } = issuePairingCode(db, callerOf(request), kind, clock());
      return {
        code,
        kind,
        expiresAt,
        bootstrapUrl: info.bootstrapUrl,
        caFingerprint: info.caFingerprint,
        qrText: kind === 'phone' ? info.qrText(code) : null,
      };
    },
  });

  app.route({
    method: 'POST',
    url: '/devices/pair',
    // Public, since the device has no credential yet; the pairing code stands in for one.
    config: { access: { public: true } },
    schema: {
      operationId: 'pairDevice',
      summary: 'Pairs this device with a one-time pairing code',
      description:
        'A phone gets its device credential in the answer, to send in the X-Motoservice-Device header; a PC gets it as a cookie, though a browser needs no code, since signing in pairs it (POST /auth/sign-in). A wrong, used or expired code, or one whose user is deactivated or may no longer pair devices, always gets INVALID_PAIRING_CODE, and after too many an address gets RATE_LIMITED for a while. Then the user signs in.',
      tags: ['devices'],
      body: pairRequest,
      response: { 200: pairResult, default: errorResponse },
    },
    handler: (request, reply) => {
      const now = clock();
      const addressKey = [addressKeyOf(request.ip)];
      const wait = byAddress.blockedFor(addressKey, now);
      if (wait > 0) {
        void reply.header('retry-after', String(Math.ceil(wait / 1000)));
        throw new ApiError('RATE_LIMITED', 429, 'Too many wrong pairing codes; try again later');
      }
      // Counted as failed until it succeeds, so that attempts made at once count too.
      const attempt = byAddress.begin(addressKey, now);
      const { code, kind, name } = request.body;
      const result = pairDevice(db, code, { kind, name }, now);
      if (result.kind === 'refused') {
        throw new ApiError('INVALID_PAIRING_CODE', 401, 'Wrong, used or expired pairing code');
      }
      if (result.kind === 'wrong-kind') {
        throw new ApiError('WRONG_DEVICE_KIND', 409, `The code pairs a ${result.codeKind}`);
      }
      attempt.succeeded();
      request.log.info(
        { deviceId: result.device.id, kind: result.device.kind },
        'A device is paired',
      );
      if (result.device.kind === 'phone') {
        return { device: result.device, credential: result.credential };
      }
      setCookie(reply, DEVICE_COOKIE, result.credential, DEVICE_COOKIE_MAX_AGE_MS);
      return { device: result.device };
    },
  });

  app.route({
    method: 'GET',
    url: '/devices',
    config: { access: { requires: ['devices.manage'] } },
    schema: {
      operationId: 'listDevices',
      summary: 'Every device ever paired, the newest first',
      tags: ['devices'],
      response: { 200: deviceList, default: errorResponse },
    },
    handler: (request) => ({ devices: listDevices(db, callerOf(request)) }),
  });

  app.route({
    method: 'POST',
    url: '/devices/:deviceId/revoke',
    config: { access: { requires: ['devices.manage'] } },
    schema: {
      operationId: 'revokeDevice',
      summary: 'Revokes a device and ends its sessions at once',
      description:
        'A revoked device never reaches the API again; pairing it anew makes a new device. The version must be the one the client read, or the answer is CONFLICT; a device revoked already is answered as it is, whatever the version, so that a retry after a lost answer succeeds. The device that sends this can not revoke itself: OWN_DEVICE.',
      tags: ['devices'],
      params: deviceParams,
      body: revokeDeviceRequest,
      response: { 200: device, default: errorResponse },
    },
    handler: (request) => {
      const result = revokeDevice(
        db,
        callerOf(request),
        request.params.deviceId,
        request.body.version,
        clock(),
      );
      switch (result.kind) {
        case 'revoked':
          return result.device;
        case 'not-found':
          throw new ApiError('NOT_FOUND', 404, 'No such device');
        case 'conflict':
          throw new ApiError(
            'CONFLICT',
            409,
            'The device changed since it was read; read it again',
          );
        case 'own-device':
          throw new ApiError('OWN_DEVICE', 409, 'Revoke this device from another one');
      }
    },
  });

  return Promise.resolve();
};
