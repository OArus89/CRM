import type { Device, PairRequest } from '@motoservice/contracts';
import { queryOptions } from '@tanstack/react-query';
import { api, call } from './client.ts';

export const DEVICES_KEY = ['devices'] as const;

/** GET /api/v1/devices: every device ever paired, the newest first (architecture §7.5). */
export const devicesQuery = queryOptions({
  queryKey: DEVICES_KEY,
  queryFn: async ({ signal }) => (await call(() => api.GET('/api/v1/devices', { signal }))).devices,
});

/** POST /api/v1/devices/pairing-codes: a one-time code for a new PC or phone. */
export function createPairingCode(kind: 'pc' | 'phone') {
  return call(() => api.POST('/api/v1/devices/pairing-codes', { body: { kind } }));
}

/** POST /api/v1/devices/pair, for this PC: the server sets its device cookie. */
export function pairThisPc(body: Omit<PairRequest, 'kind'>) {
  return call(() => api.POST('/api/v1/devices/pair', { body: { ...body, kind: 'pc' } }));
}

/** POST /api/v1/devices/{deviceId}/revoke, as of the version the page showed. */
export function revokeDevice(device: Pick<Device, 'id' | 'version'>) {
  return call(() =>
    api.POST('/api/v1/devices/{deviceId}/revoke', {
      params: { path: { deviceId: device.id } },
      body: { version: device.version },
    }),
  );
}
