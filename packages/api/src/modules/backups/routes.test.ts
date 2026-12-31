import type { Backup, BackupList, ErrorResponse } from '@motoservice/contracts';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BackupOutcome, BackupService } from '../../options.ts';
import {
  addDevice,
  addUser,
  buildTestApi,
  credentialHeaders,
  openSession,
  signedInAs,
  TEST_NOW,
  type TestApi,
} from '../../testing.ts';

const NEWEST: Backup = {
  name: 'motoservice-2026-12-30T00-00-00.000Z.tar.gz',
  createdAt: Date.UTC(2026, 11, 30),
  size: 12,
};
const OLDER: Backup = {
  name: 'motoservice-2026-12-29T00-00-00.000Z.tar.gz',
  createdAt: Date.UTC(2026, 11, 29),
  size: 34,
};
const ARCHIVE = 'archive data';

let api: TestApi;
let folder: string;
let owner: { headers: Record<string, string>; userId: string; deviceId: string };
/** What the next backup made on demand comes to. */
let outcome: BackupOutcome;
let running: boolean;

/** A stand-in for the server's backups: NEWEST is in FOLDER, OLDER is listed but gone. */
const backups: BackupService = {
  list: () => Promise.resolve([NEWEST, OLDER]),
  status: () => ({
    lastFailure: { at: TEST_NOW - 60_000, reason: 'no-space' },
    retryAt: TEST_NOW + 3_600_000,
  }),
  schedule: { dailyHour: 3, keptDaily: 14, keptWeekly: 8 },
  create: () => Promise.resolve(outcome),
  fileOf: (name) =>
    Promise.resolve(
      name === NEWEST.name || name === OLDER.name ? path.join(folder, name) : undefined,
    ),
};

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'motoservice-backups-'));
  await writeFile(path.join(folder, NEWEST.name), ARCHIVE);
  outcome = { kind: 'made', backup: NEWEST };
  running = true;
  api = await buildTestApi({ backups: () => (running ? backups : undefined) });
  const userId = await addUser(api.db, api.workshopId, { login: 'owner', presets: ['owner'] });
  const device = addDevice(api.db, api.workshopId);
  const token = openSession(api.db, {
    workshopId: api.workshopId,
    userId,
    deviceId: device.id,
    at: api.clock.now,
  });
  owner = { headers: credentialHeaders(device, token), userId, deviceId: device.id };
});

afterEach(async () => {
  await api.app.close();
  await rm(folder, { recursive: true, force: true });
});

function auditRows() {
  return api.db
    .prepare(
      'SELECT action, actor_id, device_id, entity_type, entity_id, changes FROM audit_log ORDER BY at, id',
    )
    .all();
}

function errorCode(response: { json: <T>() => T }): string {
  return response.json<ErrorResponse>().error.code;
}

describe('GET /api/v1/backups', () => {
  it('lists the backups, how the latest one fared, and the schedule', async () => {
    const response = await api.app.inject({
      method: 'GET',
      url: '/api/v1/backups',
      headers: owner.headers,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<BackupList>()).toEqual({
      backups: [NEWEST, OLDER],
      lastFailure: { at: TEST_NOW - 60_000, reason: 'no-space' },
      retryAt: TEST_NOW + 3_600_000,
      dailyHour: 3,
      keptDaily: 14,
      keptWeekly: 8,
    });
  });

  it('answers 503 while the backups are not running yet', async () => {
    running = false;

    const response = await api.app.inject({
      method: 'GET',
      url: '/api/v1/backups',
      headers: owner.headers,
    });

    expect(response.statusCode).toBe(503);
    expect(errorCode(response)).toBe('INTERNAL');
  });
});

describe('POST /api/v1/backups', () => {
  it('makes a backup on demand, and records who made it', async () => {
    const response = await api.app.inject({
      method: 'POST',
      url: '/api/v1/backups',
      headers: owner.headers,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<Backup>()).toEqual(NEWEST);
    expect(auditRows()).toEqual([
      {
        action: 'backup.created',
        actor_id: owner.userId,
        device_id: owner.deviceId,
        entity_type: 'backup',
        entity_id: NEWEST.name,
        changes: null,
      },
    ]);
  });

  it.each([
    ['no-space', 507, 'BACKUP_NO_SPACE'],
    ['check-failed', 500, 'BACKUP_CHECK_FAILED'],
    ['failed', 500, 'BACKUP_FAILED'],
  ] as const)('says why a backup failed: %s', async (reason, status, code) => {
    outcome = { kind: 'failed', reason, error: new Error('The disk is full') };

    const response = await api.app.inject({
      method: 'POST',
      url: '/api/v1/backups',
      headers: owner.headers,
    });

    expect(response.statusCode).toBe(status);
    expect(errorCode(response)).toBe(code);
    // The cause stays in the server's log.
    expect(response.body).not.toContain('The disk is full');
    expect(auditRows()).toEqual([]);
  });

  it('starts none while the server stops', async () => {
    outcome = { kind: 'stopped' };

    const response = await api.app.inject({
      method: 'POST',
      url: '/api/v1/backups',
      headers: owner.headers,
    });

    expect(response.statusCode).toBe(503);
    expect(errorCode(response)).toBe('INTERNAL');
    expect(auditRows()).toEqual([]);
  });
});

describe('GET /api/v1/backups/{name}/download', () => {
  it('sends the archive as a file to save, and records who downloaded it', async () => {
    const response = await api.app.inject({
      method: 'GET',
      url: `/api/v1/backups/${NEWEST.name}/download`,
      headers: owner.headers,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/gzip');
    expect(response.headers['content-disposition']).toBe(`attachment; filename="${NEWEST.name}"`);
    expect(response.headers['content-length']).toBe(String(ARCHIVE.length));
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toBe(ARCHIVE);
    expect(auditRows()).toEqual([
      {
        action: 'backup.downloaded',
        actor_id: owner.userId,
        device_id: owner.deviceId,
        entity_type: 'backup',
        entity_id: NEWEST.name,
        changes: null,
      },
    ]);
  });

  it('answers NOT_FOUND for a backup it does not keep, or one deleted meanwhile', async () => {
    for (const name of ['motoservice-2026-12-01T00-00-00.000Z.tar.gz', OLDER.name, '..']) {
      const response = await api.app.inject({
        method: 'GET',
        url: `/api/v1/backups/${name}/download`,
        headers: owner.headers,
      });

      expect(response.statusCode, name).toBe(404);
      expect(errorCode(response)).toBe('NOT_FOUND');
    }
    expect(auditRows()).toEqual([]);
  });

  it('sends nothing for a HEAD request, and records no download', async () => {
    const response = await api.app.inject({
      method: 'HEAD',
      url: `/api/v1/backups/${NEWEST.name}/download`,
      headers: owner.headers,
    });

    expect(response.statusCode).toBe(404);
    expect(auditRows()).toEqual([]);
  });

  it('refuses a name that reaches into another folder', async () => {
    const response = await api.app.inject({
      method: 'GET',
      url: `/api/v1/backups/..%2F${NEWEST.name}/download`,
      headers: owner.headers,
    });

    expect(response.statusCode).toBe(400);
    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });
});

it('needs backups.manage to list, make and download backups', async () => {
  const devicesOnly = await signedInAs(api, { login: 'petr', permissions: ['devices.manage'] });
  const requests = [
    { method: 'GET', url: '/api/v1/backups' },
    { method: 'POST', url: '/api/v1/backups' },
    { method: 'GET', url: `/api/v1/backups/${NEWEST.name}/download` },
  ] as const;

  for (const request of requests) {
    const response = await api.app.inject({ ...request, headers: devicesOnly });

    expect(response.statusCode, request.url).toBe(403);
    expect(errorCode(response)).toBe('FORBIDDEN');
  }
  expect(auditRows()).toEqual([]);
});
