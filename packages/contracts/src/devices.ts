import { DEVICE_NAME_MAX_LENGTH } from '@motoservice/domain';
import { z } from 'zod';

/**
 * What can be paired: a PC, with a browser, which pairs by signing in, or a phone, with the app,
 * which pairs with the owner's QR code (architecture §7.3, §7.4).
 */
export const DEVICE_KINDS = ['pc', 'phone'] as const;

export const pairingCodeRequest = z
  .object({
    kind: z.enum(DEVICE_KINDS).describe('What the code is to pair: a PC or a phone'),
  })
  .meta({ id: 'PairingCodeRequest' });

export const pairingCode = z
  .object({
    code: z
      .string()
      .describe(
        'The one-time code, such as 7KQ4-M2XD. It pairs one device of its kind, until expiresAt.',
      ),
    kind: z.string().describe(`What it pairs: ${DEVICE_KINDS.join(' or ')}`),
    expiresAt: z.number().int().describe('When it stops working, in epoch milliseconds'),
    bootstrapUrl: z
      .string()
      .nullable()
      .describe(
        'The bootstrap page, where a new PC gets the workshop CA (architecture §7.3). Null when the server has no LAN address.',
      ),
    caFingerprint: z
      .string()
      .describe('The SHA-256 of the workshop CA certificate, as the bootstrap page shows it'),
    qrText: z
      .string()
      .nullable()
      .describe(
        "For a phone: the pairing QR code's text, with the code in it (architecture §7.4). Null for a PC, and when the server has no LAN address.",
      ),
  })
  .meta({ id: 'PairingCode' });

export const pairRequest = z
  .object({
    kind: z
      .enum(DEVICE_KINDS)
      .describe(
        'What this device is: phone for the app, which gets its credential in the answer, or pc for a browser, which gets it as a cookie, though a browser now pairs by signing in instead. A code for the other kind gets WRONG_DEVICE_KIND and still works on the right device.',
      ),
    code: z
      .string()
      .min(1)
      .max(32)
      .describe('The pairing code, in any case, with or without its hyphen'),
    name: z
      .string()
      .trim()
      .min(1)
      .max(DEVICE_NAME_MAX_LENGTH)
      .describe('A name for this device, such as Front desk'),
  })
  .meta({ id: 'PairRequest' });

export const device = z
  .object({
    id: z.string(),
    kind: z.string().describe(`${DEVICE_KINDS.join(' or ')}`),
    name: z.string(),
    pairedAt: z.number().int().describe('When it was paired, in epoch milliseconds'),
    lastSeenAt: z
      .number()
      .int()
      .nullable()
      .describe('When someone last used it signed in, to the minute or so; null until then'),
    revokedAt: z
      .number()
      .int()
      .nullable()
      .describe('When it was revoked; a revoked device never reaches the API again'),
    version: z
      .number()
      .int()
      .describe('The version to send back with a change, such as revoking it'),
    current: z.boolean().describe('Whether it is the device that sent the request'),
  })
  .meta({ id: 'Device' });

export const pairResult = z
  .object({
    device,
    credential: z
      .string()
      .optional()
      .describe(
        'The device credential, for a phone: the app sends it in the X-Motoservice-Device header. A PC gets it as a cookie instead.',
      ),
  })
  .meta({ id: 'PairResult' });

export const deviceList = z
  .object({
    devices: z.array(device).describe('Every device ever paired, the newest first'),
  })
  .meta({ id: 'DeviceList' });

export const revokeDeviceRequest = z
  .object({
    version: z.number().int().describe('The version of the device as the client read it'),
  })
  .meta({ id: 'RevokeDeviceRequest' });

export const deviceParams = z.object({ deviceId: z.string().min(1).max(64) });

export type PairingCodeRequest = z.infer<typeof pairingCodeRequest>;
export type PairingCode = z.infer<typeof pairingCode>;
export type PairRequest = z.infer<typeof pairRequest>;
export type Device = z.infer<typeof device>;
export type PairResult = z.infer<typeof pairResult>;
export type DeviceList = z.infer<typeof deviceList>;
export type RevokeDeviceRequest = z.infer<typeof revokeDeviceRequest>;
