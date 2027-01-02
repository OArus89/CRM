import type { Backup, BackupList, ErrorResponse } from '@motoservice/contracts';
import { PASSWORD_MAX_LENGTH } from '@motoservice/domain';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BackupOutcome,
  BackupService,
  RestoreRequest,
  RestoreRequestOutcome,
  RestoreResult,
} from '../../options.ts';
import {
  addDevice,
  addUser,
  buildTestApi,
  credentialHeaders,
  openSession,
  signedInAs,
  TEST_NOW,
  TEST_PASSWORD,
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
const LAST_RESTORE: RestoreResult = {
  at: TEST_NOW - 120_000,
  backup: OLDER.name,
  backupCreatedAt: OLDER.createdAt,
  outcome: 'failed',
  reason: 'failed',
  carryOver: null,
};

let api: TestApi;
let folder: string;
let owner: { headers: Record<string, string>; userId: string; deviceId: string };
/** What the next backup made on demand comes to. */
let outcome: BackupOutcome;
let running: boolean;
/** What the next request for a restore comes to, and what it waits for first, if anything. */
let restoreOutcome: RestoreRequestOutcome;
let restoreGate: (() => Promise<void>) | undefined;
/** The restores asked for, as the service got them, and how often it was told to restart. */
let restoreRequests: ({ name: string } & RestoreRequest)[];
let restarts: number;
/** The latest restore, as the server found it when it started. */
let lastRestore: RestoreResult;

/** A stand-in for the server's backups: NEWEST is in FOLDER, OLDER is listed but gone. */
const backups: BackupService = {
  list: () => Promise.resolve([NEWEST, OLDER]),
  status: () => ({
    lastFailure: { at: TEST_NOW - 60_000, reason: 'no-space' },
    retryAt: TEST_NOW + 3_600_000,
    lastRestore,
  }),
  schedule: { dailyHour: 3, keptDaily: 14, keptWeekly: 8 },
  create: () => Promise.resolve(outcome),
  fileOf: (name) =>
    Promise.resolve(
      name === NEWEST.name || name === OLDER.name ? path.join(folder, name) : undefined,
    ),
  requestRestore: async (name, request) => {
    restoreRequests.push({ name, ...request });
    await restoreGate?.();
    return restoreOutcome;
  },
  receive: () => Promise.resolve({ kind: 'stopped' }),
  restart: () => {
    restarts += 1;
  },
};

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'motoservice-backups-'));
  await writeFile(path.join(folder, NEWEST.name), ARCHIVE);
  outcome = { kind: 'made', backup: NEWEST };
  running = true;
  restoreOutcome = { kind: 'requested' };
  restoreGate = undefined;
  restoreRequests = [];
  restarts = 0;
  lastRestore = LAST_RESTORE;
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
      lastRestore: {
        at: TEST_NOW - 120_000,
        backupName: OLDER.name,
        backupCreatedAt: OLDER.createdAt,
        outcome: 'failed',
        reason: 'failed',
        carryOver: null,
      },
    });
  });

  it("says what became of the staff's passwords, logins and sets in the latest restore", async () => {
    for (const carryOver of ['carried-over', 'not-carried-over', 'owners-kept'] as const) {
      lastRestore = { ...LAST_RESTORE, outcome: 'restored', reason: null, carryOver };

      const response = await api.app.inject({
        method: 'GET',
        url: '/api/v1/backups',
        headers: owner.headers,
      });

      expect(response.json<BackupList>().lastRestore).toEqual({
        at: LAST_RESTORE.at,
        backupName: OLDER.name,
        backupCreatedAt: OLDER.createdAt,
        outcome: 'restored',
        reason: null,
        carryOver,
      });
    }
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

describe('POST /api/v1/backups/{name}/restore', () => {
  function restore(password = TEST_PASSWORD, headers = owner.headers) {
    return api.app.inject({
      method: 'POST',
      url: `/api/v1/backups/${NEWEST.name}/restore`,
      headers,
      payload: { password },
    });
  }

  it('asks for the restore once the password checks out, records it, and restarts once the answer is out', async () => {
    const response = await restore();

    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ restarting: true });
    expect(restoreRequests).toEqual([
      {
        name: NEWEST.name,
        requestedBy: { userId: owner.userId, deviceId: owner.deviceId },
        newDevice: null,
      },
    ]);
    expect(auditRows()).toEqual([
      {
        action: 'backup.restore_requested',
        actor_id: owner.userId,
        device_id: owner.deviceId,
        entity_type: 'backup',
        entity_id: NEWEST.name,
        changes: null,
      },
    ]);
    expect(restarts).toBe(1);
  });

  it('restarts at once when the client is gone before the answer, which can take minutes', async () => {
    let reached!: () => void;
    const asked = new Promise<void>((resolve) => (reached = resolve));
    let answer!: () => void;
    restoreGate = () => {
      reached();
      return new Promise<void>((resolve) => (answer = resolve));
    };
    const address = await api.app.listen({ host: '127.0.0.1', port: 0 });
    const client = http.request(`${address}/api/v1/backups/${NEWEST.name}/restore`, {
      method: 'POST',
      headers: { ...owner.headers, 'content-type': 'application/json' },
    });
    client.on('error', () => undefined);
    client.end(JSON.stringify({ password: TEST_PASSWORD }));
    await asked;

    client.destroy();
    await vi.waitFor(async () => expect(await connections()).toBe(0));
    answer();

    await vi.waitFor(() => expect(restarts).toBe(1));
    expect(restoreRequests).toHaveLength(1);
  });

  it('still says the server restarts when the audit log cannot record the request', async () => {
    api.db.exec('DROP TABLE audit_log');

    const response = await restore();

    expect(response.statusCode).toBe(202);
    expect(restoreRequests).toHaveLength(1);
    expect(restarts).toBe(1);
  });

  it('takes the longest password an account may have', async () => {
    const password = 'p'.repeat(PASSWORD_MAX_LENGTH);
    const userId = await addUser(api.db, api.workshopId, {
      login: 'long',
      password,
      presets: ['owner'],
    });
    const device = addDevice(api.db, api.workshopId);
    const token = openSession(api.db, {
      workshopId: api.workshopId,
      userId,
      deviceId: device.id,
      at: api.clock.now,
    });

    const response = await restore(password, credentialHeaders(device, token));

    expect(response.statusCode).toBe(202);
  });

  it('refuses a wrong password, asks for nothing, and keeps the session', async () => {
    const response = await restore('not the password');

    expect(response.statusCode).toBe(403);
    expect(errorCode(response)).toBe('WRONG_PASSWORD');
    expect(restoreRequests).toEqual([]);
    expect(restarts).toBe(0);
    const session = await api.app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: owner.headers,
    });
    expect(session.statusCode).toBe(200);
  });

  it('takes no password after five wrong ones, until a quarter of an hour has passed', async () => {
    for (let i = 0; i < 5; i += 1) {
      expect((await restore('not the password')).statusCode).toBe(403);
    }

    const refused = await restore();

    expect(refused.statusCode).toBe(429);
    expect(errorCode(refused)).toBe('RATE_LIMITED');
    expect(refused.headers['retry-after']).toBe('900');
    expect(restoreRequests).toEqual([]);

    api.clock.now += 15 * 60_000;
    expect((await restore()).statusCode).toBe(202);
  });

  it("counts wrong passwords together with those typed to change one's own (docs/modules/users.md)", async () => {
    for (let i = 0; i < 4; i += 1) {
      const change = await api.app.inject({
        method: 'POST',
        url: '/api/v1/auth/change-password',
        headers: { ...owner.headers, 'idempotency-key': `change-${i}` },
        payload: { currentPassword: 'not the password', newPassword: 'New password 2027' },
      });
      expect(errorCode(change)).toBe('WRONG_PASSWORD');
    }
    expect(errorCode(await restore('not the password'))).toBe('WRONG_PASSWORD');

    const refused = await restore();

    expect(refused.statusCode).toBe(429);
    expect(errorCode(refused)).toBe('RATE_LIMITED');
    expect(restoreRequests).toEqual([]);
  });

  it.each([
    [{ kind: 'not-found' }, 404, 'NOT_FOUND'],
    [{ kind: 'damaged' }, 422, 'BACKUP_DAMAGED'],
    [{ kind: 'before-setup' }, 422, 'BACKUP_BEFORE_SETUP'],
    [{ kind: 'too-new' }, 422, 'BACKUP_TOO_NEW'],
    [{ kind: 'no-space' }, 507, 'BACKUP_NO_SPACE'],
    [{ kind: 'leaves-no-owner' }, 409, 'RESTORE_LEAVES_NO_OWNER'],
    [{ kind: 'pending' }, 409, 'CONFLICT'],
    [{ kind: 'stopped' }, 503, 'INTERNAL'],
    [{ kind: 'failed', error: new Error('The disk is full') }, 500, 'INTERNAL'],
  ] as const)('says why no restore was asked for: %o', async (refusal, status, code) => {
    restoreOutcome = refusal;

    const response = await restore();

    expect(response.statusCode).toBe(status);
    expect(errorCode(response)).toBe(code);
    expect(response.body).not.toContain('The disk is full');
    expect(auditRows()).toEqual([]);
    expect(restarts).toBe(0);
  });

  it('needs backups.restore besides backups.manage', async () => {
    for (const [login, permissions] of [
      ['manager', ['backups.manage']],
      ['restorer', ['backups.restore']],
    ] as const) {
      const headers = await signedInAs(api, { login, permissions });

      const response = await restore(TEST_PASSWORD, headers);

      expect(response.statusCode, login).toBe(403);
      expect(errorCode(response)).toBe('FORBIDDEN');
    }
    expect(restoreRequests).toEqual([]);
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

/** How many connections the test API's server holds. */
function connections(): Promise<number> {
  return new Promise((resolve, reject) => {
    api.app.server.getConnections((error, count) => {
      if (error) reject(error);
      else resolve(count);
    });
  });
}
