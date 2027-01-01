import {
  errorResponse,
  session,
  SETUP_CODE_HEADER,
  setupBackups,
  setupResult,
  setupState,
  uploadedBackup,
  type Backup,
} from '@motoservice/contracts';
import { ormOf, schema } from '@motoservice/db';
import { canonicalCode, PERMISSIONS, PRESETS, RECOVERY_CODE_GROUPS } from '@motoservice/domain';
import { asc, eq } from 'drizzle-orm';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  BackupService,
  ReceiveOutcome,
  RestoreRequest,
  RestoreRequestOutcome,
  RestoreResult,
} from '../../options.ts';
import { DEVICE_COOKIE } from '../../platform/auth/credentials.ts';
import { hashToken, verifyPassword } from '../../platform/auth/secrets.ts';
import {
  buildFreshTestApi,
  buildTestApi,
  signedInAs,
  TEST_NOW,
  TEST_SETUP_CODE,
  type FreshTestApi,
} from '../../testing.ts';

const PASSWORD = 'Owner-password-2026';
const WRONG_CODE = '0000-0000-0000';
const QUARTER_HOUR_MS = 15 * 60 * 1000;

/** What the setup screen sends, with CODE. */
function setupBody(code = TEST_SETUP_CODE) {
  return {
    code,
    workshop: { name: ' Moto Garage ', timezone: 'europe/moscow' },
    owner: { displayName: ' Ivan Petrov ', login: ' Ivan.Petrov ', password: PASSWORD },
    device: { name: ' Front desk ' },
  };
}

type SetupBody = ReturnType<typeof setupBody>;

const apis: FreshTestApi[] = [];

async function freshApi(options?: Parameters<typeof buildFreshTestApi>[0]) {
  const api = await buildFreshTestApi(options);
  apis.push(api);
  return api;
}

afterEach(async () => {
  await Promise.all(apis.splice(0).map((api) => api.app.close()));
});

function setUp(api: FreshTestApi, body: SetupBody, remoteAddress = '192.168.1.50') {
  return api.app.inject({ method: 'POST', url: '/api/v1/setup', payload: body, remoteAddress });
}

async function setupNeeded(api: { app: FreshTestApi['app'] }) {
  const response = await api.app.inject({ method: 'GET', url: '/api/v1/setup' });
  return setupState.parse(response.json()).needed;
}

const errorCode = (response: { json: () => unknown }) =>
  errorResponse.parse(response.json()).error.code;

/** The cookies a response sets, as the Cookie header the browser sends back. */
function cookiesSet(response: { headers: Record<string, unknown> }): string {
  const headers = response.headers['set-cookie'];
  return (Array.isArray(headers) ? headers.map(String) : [])
    .map((header) => header.split(';')[0])
    .join('; ');
}

/** GET /auth/session with the cookies RESPONSE set: what the PC does with them next. */
function sessionWith(
  api: { app: FreshTestApi['app'] },
  response: { headers: Record<string, unknown> },
) {
  return api.app.inject({
    method: 'GET',
    url: '/api/v1/auth/session',
    headers: { cookie: cookiesSet(response) },
  });
}

/** Every value the database holds, as one text. */
function everything(api: FreshTestApi): string {
  const tables = api.db
    .prepare<[], { name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table'")
    .all();
  return JSON.stringify(tables.map(({ name }) => api.db.prepare(`SELECT * FROM "${name}"`).all()));
}

describe('GET /api/v1/setup', () => {
  it('says a server waits for its setup until it hears from the PC that sent it', async () => {
    const api = await freshApi();

    const before = await setupNeeded(api);
    const response = await setUp(api, setupBody());
    const pending = await setupNeeded(api);
    await sessionWith(api, response);

    expect([before, pending]).toEqual([true, true]);
    expect(await setupNeeded(api)).toBe(false);
  });
});

describe('POST /api/v1/setup', () => {
  it('sets up the workshop, and signs the owner in on the PC that sent it', async () => {
    const api = await freshApi();

    // As a person may type the code: in lowercase, without its hyphens.
    const response = await setUp(api, setupBody('7kq4m2xd9h3b'));

    expect(response.statusCode).toBe(200);
    const { user, recoveryCode, ...rest } = setupResult.parse(response.json());
    expect(user).toMatchObject({ login: 'ivan.petrov', displayName: 'Ivan Petrov' });
    expect(rest).toEqual({
      workshop: { name: 'Moto Garage', timezone: 'Europe/Moscow' },
      permissions: [...PERMISSIONS].sort(),
      expiresAt: TEST_NOW + 30 * 24 * 60 * 60 * 1000,
    });
    expect(recoveryCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){4}$/);
    // The PC is paired for as long as a browser keeps a cookie, and the owner signed in on it.
    expect(response.headers['set-cookie']).toEqual([
      expect.stringMatching(
        /^motoservice_device=[\w-]{43}; Path=\/; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict$/,
      ),
      expect.stringMatching(
        /^motoservice_session=[\w-]{43}; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict$/,
      ),
    ]);
    const check = await sessionWith(api, response);
    expect(check.statusCode).toBe(200);
    expect(session.parse(check.json()).user.login).toBe('ivan.petrov');
  });

  it('keeps the workshop, its presets, the owner, the PC and what happened', async () => {
    const api = await freshApi();

    await setUp(api, setupBody());

    const orm = ormOf(api.db);
    expect(orm.select().from(schema.workshops).all()).toEqual([
      expect.objectContaining({
        name: 'Moto Garage',
        timezone: 'Europe/Moscow',
        currency: 'RUB',
        createdAt: TEST_NOW,
      }),
    ]);
    const presets = orm.select({ preset: schema.permissionSets.preset });
    expect(
      presets
        .from(schema.permissionSets)
        .all()
        .map(({ preset }) => preset)
        .sort(),
    ).toEqual([...PRESETS].sort());
    const [owner, ...others] = orm.select().from(schema.users).all();
    expect(others).toEqual([]);
    expect(owner).toMatchObject({
      login: 'ivan.petrov',
      displayName: 'Ivan Petrov',
      status: 'active',
    });
    expect(
      presets
        .from(schema.userPermissionSets)
        .innerJoin(
          schema.permissionSets,
          eq(schema.permissionSets.id, schema.userPermissionSets.permissionSetId),
        )
        .all(),
    ).toEqual([{ preset: 'owner' }]);
    const [device] = orm.select().from(schema.devices).all();
    // Not seen until its credential reaches the server.
    expect(device).toMatchObject({
      kind: 'pc',
      name: 'Front desk',
      lastSeenAt: null,
      revokedAt: null,
    });
    expect(
      orm
        .select()
        .from(schema.auditLog)
        .orderBy(asc(schema.auditLog.id))
        .all()
        .map(({ action, entityType, actorId, deviceId }) => [
          action,
          entityType,
          actorId,
          deviceId,
        ]),
    ).toEqual([
      ['workshop.created', 'workshop', owner?.id, device?.id],
      ['user.created', 'user', owner?.id, device?.id],
      ['device.paired', 'device', owner?.id, device?.id],
      ['auth.signed_in', 'session', owner?.id, device?.id],
    ]);
  });

  it('spends the code once the PC that sent the setup uses what it got', async () => {
    const api = await freshApi();

    const first = await setUp(api, setupBody());
    const spentBefore = api.spent();
    const used = await sessionWith(api, first);
    await sessionWith(api, first);
    const again = await setUp(api, setupBody());

    expect(first.statusCode).toBe(200);
    expect(used.statusCode).toBe(200);
    // Spent by the first request that used it, and only once.
    expect([spentBefore, api.spent()]).toEqual([0, 1]);
    expect(again.statusCode).toBe(409);
    expect(errorCode(again)).toBe('ALREADY_SET_UP');
    expect(ormOf(api.db).select().from(schema.workshops).all()).toHaveLength(1);
  });

  it('can be sent again when its answer never reached the PC, and replaces the setup', async () => {
    const api = await freshApi();
    const first = await setUp(api, setupBody());

    // The answer was lost: the owner sends the setup again, and fixes the workshop's name.
    const body = setupBody();
    body.workshop.name = 'Moto Garage North';
    body.owner.password = 'Another-password-2026';
    const second = await setUp(api, body);

    expect(second.statusCode).toBe(200);
    expect(errorCode(await sessionWith(api, first))).toBe('DEVICE_NOT_PAIRED');
    expect((await sessionWith(api, second)).statusCode).toBe(200);
    const orm = ormOf(api.db);
    expect(orm.select().from(schema.workshops).all()).toEqual([
      expect.objectContaining({ name: 'Moto Garage North', version: 2 }),
    ]);
    const [owner, ...others] = orm.select().from(schema.users).all();
    expect(others).toEqual([]);
    expect(await verifyPassword('Another-password-2026', owner?.passwordHash ?? '')).toBe(true);
    const { recoveryCode } = setupResult.parse(second.json());
    const typed = canonicalCode(recoveryCode, RECOVERY_CODE_GROUPS) ?? '';
    expect(await verifyPassword(typed, owner?.recoveryCodeHash ?? '')).toBe(true);
    const [lost, kept, ...more] = orm
      .select()
      .from(schema.devices)
      .orderBy(asc(schema.devices.id))
      .all();
    expect(more).toEqual([]);
    expect(lost?.revokedAt).toBe(TEST_NOW);
    expect(kept?.revokedAt).toBeNull();
    expect(
      orm
        .select()
        .from(schema.sessions)
        .all()
        .map(({ endedAt }) => endedAt),
    ).toEqual([TEST_NOW, null]);
    expect(
      orm
        .select()
        .from(schema.auditLog)
        .orderBy(asc(schema.auditLog.id))
        .all()
        .slice(4)
        .map(({ action, entityId, deviceId }) => [action, entityId, deviceId]),
    ).toEqual([
      ['setup.repeated', owner?.workshopId, kept?.id],
      ['device.revoked', lost?.id, kept?.id],
      ['device.paired', kept?.id, kept?.id],
      ['auth.signed_in', expect.any(String), kept?.id],
    ]);
  });

  it('is refused once someone signs in on the PC it paired', async () => {
    const api = await freshApi();
    const first = await setUp(api, setupBody());
    const device = cookiesSet(first).split('; ')[0] ?? '';

    // The session cookie was lost, but the device's arrived: the owner signs in with it.
    const signIn = await api.app.inject({
      method: 'POST',
      url: '/api/v1/auth/sign-in',
      headers: { cookie: device },
      payload: { login: 'ivan.petrov', password: PASSWORD },
    });
    const again = await setUp(api, setupBody());

    expect(signIn.statusCode).toBe(200);
    expect(errorCode(again)).toBe('ALREADY_SET_UP');
  });

  it('makes one setup at a time, so that one sent at once cannot replace it', async () => {
    const api = await freshApi();

    const [first, second] = await Promise.all([setUp(api, setupBody()), setUp(api, setupBody())]);

    expect(first?.statusCode).toBe(200);
    expect(second?.statusCode).toBe(409);
    expect(second && errorCode(second)).toBe('SETUP_IN_PROGRESS');
    // Its code was right, so it was no wrong guess: the address may still make all ten.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await setUp(api, setupBody(WRONG_CODE))).statusCode).toBe(401);
    }
    expect(first && (await sessionWith(api, first)).statusCode).toBe(200);
    expect(ormOf(api.db).select().from(schema.devices).all()).toHaveLength(1);
  });

  it('answers every wrong code alike, and sets nothing up', async () => {
    const api = await freshApi();

    const answers = await Promise.all(
      ['7KQ4-M2XD-9H3C', WRONG_CODE, 'not a code', '7KQ4-M2XD'].map(async (code) => {
        const response = await setUp(api, setupBody(code));
        return [response.statusCode, errorCode(response)];
      }),
    );

    expect(answers).toEqual(Array(4).fill([401, 'INVALID_SETUP_CODE']));
    expect(api.spent()).toBe(0);
    expect(await setupNeeded(api)).toBe(true);
  });

  it('stops an address after ten wrong codes, even with the right one, for a quarter of an hour', async () => {
    const api = await freshApi();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await setUp(api, setupBody(WRONG_CODE))).statusCode).toBe(401);
    }

    const blocked = await setUp(api, setupBody());
    const elsewhere = await setUp(api, setupBody(WRONG_CODE), '192.168.1.51');
    api.clock.now += QUARTER_HOUR_MS;
    const later = await setUp(api, setupBody());

    expect(blocked.statusCode).toBe(429);
    expect(errorCode(blocked)).toBe('RATE_LIMITED');
    expect(blocked.headers['retry-after']).toBe('900');
    expect(elsewhere.statusCode).toBe(401);
    expect(later.statusCode).toBe(200);
  });

  it('counts an IPv6 client by its /64 (#60)', async () => {
    const api = await freshApi();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const address = `2001:db8:1:2::${(attempt + 1).toString(16)}`;
      expect((await setUp(api, setupBody(WRONG_CODE), address)).statusCode).toBe(401);
    }

    const sameNetwork = await setUp(api, setupBody(), '2001:db8:1:2:a:b:c:d');
    const otherNetwork = await setUp(api, setupBody(WRONG_CODE), '2001:db8:1:3::1');

    expect(sameNetwork.statusCode).toBe(429);
    expect(otherNetwork.statusCode).toBe(401);
  });

  it('checks the rest before the code, so that a refusal never tells whether the code was right', async () => {
    const api = await freshApi();
    const mistakes: ((body: SetupBody) => void)[] = [
      (body) => (body.workshop.timezone = 'Mars/Olympus'),
      (body) => (body.workshop.timezone = '+03:00'),
      (body) => (body.workshop.name = '   '),
      (body) => (body.owner.login = 'ivan petrov'),
      (body) => (body.owner.password = 'short12'),
      (body) => (body.device.name = ''),
    ];

    const answers = [];
    for (const code of [TEST_SETUP_CODE, WRONG_CODE]) {
      for (const mistake of mistakes) {
        const body = setupBody(code);
        mistake(body);
        const response = await setUp(api, body);
        answers.push([response.statusCode, errorCode(response)]);
      }
    }

    expect(answers).toEqual(Array(12).fill([400, 'VALIDATION_FAILED']));
    expect(api.spent()).toBe(0);
    // Six of them had a wrong code, and none counted as a guess.
    expect((await setUp(api, setupBody())).statusCode).toBe(200);
  });

  it('is refused on a server in use', async () => {
    const api = await buildTestApi();
    const headers = await signedInAs(api, { login: 'owner', presets: ['owner'] });
    await api.app.inject({ method: 'GET', url: '/api/v1/auth/session', headers });

    const response = await api.app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: setupBody(),
    });

    expect(response.statusCode).toBe(409);
    expect(errorCode(response)).toBe('ALREADY_SET_UP');
    expect(await setupNeeded(api)).toBe(false);
    await api.app.close();
  });

  it('sets up nothing on a server that has no setup code', async () => {
    const api = await freshApi({ setupCode: null });

    const response = await setUp(api, setupBody());

    expect(response.statusCode).toBe(401);
    expect(errorCode(response)).toBe('INVALID_SETUP_CODE');
  });

  it("answers the owner even when the code's file can't be removed", async () => {
    const api = await freshApi({ spend: () => Promise.reject(new Error('EACCES')) });

    const response = await setUp(api, setupBody());
    const first = await sessionWith(api, response);
    const second = await sessionWith(api, response);

    expect([response.statusCode, first.statusCode, second.statusCode]).toEqual([200, 200, 200]);
    // Tried once: the next start removes the file of a setup that is done.
    expect(api.spent()).toBe(1);
  });
});

describe('what setting up keeps', () => {
  it('holds no password, code or credential in plain text', async () => {
    const api = await freshApi();

    const response = await setUp(api, setupBody());

    const { recoveryCode } = setupResult.parse(response.json());
    const credentials = cookiesSet(response)
      .split('; ')
      .map((cookie) => cookie.slice(cookie.indexOf('=') + 1));
    expect(credentials).toHaveLength(2);
    const kept = everything(api);
    for (const secret of [
      PASSWORD,
      TEST_SETUP_CODE,
      TEST_SETUP_CODE.replaceAll('-', ''),
      recoveryCode,
      recoveryCode.replaceAll('-', ''),
      ...credentials,
    ]) {
      expect(kept).not.toContain(secret);
    }
  });

  it("keeps a hash of the recovery code that knows it however it's typed", async () => {
    const api = await freshApi();

    const response = await setUp(api, setupBody());

    const { recoveryCode } = setupResult.parse(response.json());
    const [owner] = ormOf(api.db).select().from(schema.users).all();
    const hash = owner?.recoveryCodeHash ?? '';
    const typed = canonicalCode(recoveryCode.toLowerCase(), RECOVERY_CODE_GROUPS) ?? '';
    expect(await verifyPassword(typed, hash)).toBe(true);
    expect(await verifyPassword('0'.repeat(20), hash)).toBe(false);
  });
});

describe('restoring a backup in place of a setup', () => {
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
  const LAST_RESTORE: RestoreResult = {
    at: TEST_NOW - 120_000,
    backup: OLDER.name,
    backupCreatedAt: OLDER.createdAt,
    outcome: 'failed',
    reason: 'failed',
  };

  /** What a PC uploads, and the backup the server finds it to be. */
  const ARCHIVE = Buffer.from('the bytes of a backup');
  const UPLOADED: Backup = {
    name: 'motoservice-2026-12-20T00-00-00.000Z.tar.gz',
    createdAt: Date.UTC(2026, 11, 20),
    size: ARCHIVE.length,
  };

  /**
   * Backups as the setup routes see them: two kept, what a request for a restore comes to, and what
   * an upload does.
   */
  function stubBackups(
    outcome: RestoreRequestOutcome = { kind: 'requested' },
    checked: Promise<void> = Promise.resolve(),
    received: ReceiveOutcome = { kind: 'received', backup: UPLOADED },
  ) {
    const requests: ({ name: string } & RestoreRequest)[] = [];
    const uploads: { bytes: Buffer; size: number }[] = [];
    let restarts = 0;
    const service: BackupService = {
      list: () => Promise.resolve([NEWEST, OLDER]),
      status: () => ({ lastFailure: null, retryAt: null, lastRestore: LAST_RESTORE }),
      schedule: { dailyHour: 3, keptDaily: 14, keptWeekly: 8 },
      create: () => Promise.resolve({ kind: 'stopped' }),
      fileOf: () => Promise.resolve(undefined),
      requestRestore: async (name, request) => {
        requests.push({ name, ...request });
        await checked;
        return outcome;
      },
      receive: async (source, size) => {
        const chunks: Buffer[] = [];
        for await (const chunk of source) chunks.push(chunk as Buffer);
        uploads.push({ bytes: Buffer.concat(chunks), size });
        return received;
      },
      restart: () => {
        restarts += 1;
      },
    };
    return { service, requests, uploads, restarts: () => restarts };
  }

  /**
   * Uploads SIZE bytes to the server on PORT as a browser does, which sends the whole file before
   * it reads the answer, and gives the answer's first line: undefined when that takes over 10 s.
   */
  function sentWhole(port: number, size: number): Promise<string | undefined> {
    return new Promise((resolve) => {
      const socket = connect(port, '127.0.0.1');
      const chunk = Buffer.alloc(256 * 1024, 7);
      let timer: NodeJS.Timeout | undefined = undefined;
      const done = (line: string | undefined) => {
        clearTimeout(timer);
        socket.destroy();
        resolve(line);
      };
      timer = setTimeout(() => {
        done(undefined);
      }, 10_000);
      socket.on('error', () => {
        done(undefined);
      });
      // Only once the last of the file is out of the PC's hands.
      const readAnswer = () => {
        let answer = '';
        socket.on('data', (data: Buffer) => {
          answer += data.toString('latin1');
          const end = answer.indexOf('\r\n');
          if (end >= 0) done(answer.slice(0, end));
        });
      };
      socket.on('connect', () => {
        socket.write(
          [
            'POST /api/v1/setup/backups HTTP/1.1',
            'Host: 127.0.0.1',
            'Content-Type: application/gzip',
            `Content-Length: ${size}`,
            `${SETUP_CODE_HEADER}: ${TEST_SETUP_CODE}`,
            '',
            '',
          ].join('\r\n'),
        );
        let sent = 0;
        const send = () => {
          while (sent < size) {
            sent += chunk.length;
            const last = sent >= size;
            const flowing = socket.write(chunk, last ? readAnswer : undefined);
            if (!flowing && !last) {
              socket.once('drain', send);
              return;
            }
          }
        };
        send();
      });
    });
  }

  /** Uploads FILE, as the restore page sends it, with CODE in its header unless it is null. */
  function upload(
    api: FreshTestApi,
    code: string | null = TEST_SETUP_CODE,
    file: Buffer | Readable = ARCHIVE,
    remoteAddress = '192.168.1.50',
  ) {
    return api.app.inject({
      method: 'POST',
      url: '/api/v1/setup/backups',
      headers: {
        'content-type': 'application/gzip',
        ...(code !== null && { [SETUP_CODE_HEADER]: code }),
      },
      payload: file,
      remoteAddress,
    });
  }

  function restoreBody(code = TEST_SETUP_CODE, backup = NEWEST.name) {
    return { code, backup, device: { name: ' Office PC ' } };
  }

  function restore(
    api: FreshTestApi,
    body: ReturnType<typeof restoreBody>,
    remoteAddress = '192.168.1.50',
  ) {
    return api.app.inject({
      method: 'POST',
      url: '/api/v1/setup/restore',
      payload: body,
      remoteAddress,
    });
  }

  /** The device credential a response sets as a cookie; undefined when it sets none. */
  function deviceCredential(response: { headers: Record<string, unknown> }): string | undefined {
    return cookiesSet(response)
      .split('; ')
      .find((cookie) => cookie.startsWith(`${DEVICE_COOKIE}=`))
      ?.slice(DEVICE_COOKIE.length + 1);
  }

  it('lists the backups the server keeps, and the latest restore, while it waits for its setup', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });

    const response = await api.app.inject({ method: 'GET', url: '/api/v1/setup/backups' });

    expect(response.statusCode).toBe(200);
    expect(setupBackups.parse(response.json())).toEqual({
      backups: [NEWEST, OLDER],
      lastRestore: {
        at: LAST_RESTORE.at,
        backupName: OLDER.name,
        backupCreatedAt: OLDER.createdAt,
        outcome: 'failed',
        reason: 'failed',
      },
    });
  });

  it('restores a backup with the setup code, and the PC becomes a device of the restored data', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });

    const response = await restore(api, restoreBody(TEST_SETUP_CODE.toLowerCase()));

    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ restarting: true });
    const credential = deviceCredential(response);
    expect(credential).toMatch(/^[\w-]{43}$/);
    expect(backups.requests).toEqual([
      {
        name: NEWEST.name,
        requestedBy: null,
        newDevice: {
          id: expect.any(String) as unknown,
          kind: 'pc',
          name: 'Office PC',
          credentialHash: hashToken(credential ?? ''),
          lastSeenAt: null,
          createdAt: TEST_NOW,
        },
      },
    ]);
    // Once the answer is out, as for a restore a signed-in user asks for.
    expect(backups.restarts()).toBe(1);
    // The setup code stays until a device reaches the restored server: this may never get through.
    expect(api.spent()).toBe(0);
  });

  it('turns away a wrong code, and counts it with the wrong codes of setting up', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });
    for (let attempt = 0; attempt < 9; attempt += 1) {
      expect((await setUp(api, setupBody(WRONG_CODE))).statusCode).toBe(401);
    }

    const wrong = await restore(api, restoreBody(WRONG_CODE));
    const right = await restore(api, restoreBody());

    expect(wrong.statusCode).toBe(401);
    expect(errorCode(wrong)).toBe('INVALID_SETUP_CODE');
    expect(right.statusCode).toBe(429);
    expect(errorCode(right)).toBe('RATE_LIMITED');
    expect(Number(right.headers['retry-after'])).toBeGreaterThan(0);
    expect(backups.requests).toEqual([]);
    expect(deviceCredential(wrong)).toBeUndefined();
  });

  it('restores or sets up, one at a time, and sets up no more once a restore is taken', async () => {
    // The check of the backup takes a while, as a real one does.
    let check!: () => void;
    const backups = stubBackups(
      { kind: 'requested' },
      new Promise<void>((resolve) => (check = resolve)),
    );
    const api = await freshApi({ backups: () => backups.service });

    const restoring = restore(api, restoreBody());
    await vi.waitFor(() => expect(backups.requests).toHaveLength(1));
    const meanwhile = await setUp(api, setupBody());
    const alongside = await restore(api, restoreBody());
    check();
    const taken = await restoring;
    const after = await setUp(api, setupBody());
    const again = await restore(api, restoreBody());

    expect([meanwhile.statusCode, errorCode(meanwhile)]).toEqual([409, 'SETUP_IN_PROGRESS']);
    // The first may yet be refused: the PC that asked alongside is to try again, not to wait for
    // a restart that may never come.
    expect([alongside.statusCode, errorCode(alongside)]).toEqual([409, 'SETUP_IN_PROGRESS']);
    expect(taken.statusCode).toBe(202);
    expect([after.statusCode, errorCode(after)]).toEqual([409, 'SETUP_IN_PROGRESS']);
    // Taken, it is under way, as the backups screen says of one: the page waits for the restart.
    expect([again.statusCode, errorCode(again)]).toEqual([409, 'CONFLICT']);
    expect(backups.requests).toHaveLength(1);
    expect(ormOf(api.db).select().from(schema.workshops).all()).toEqual([]);
  });

  it('turns a restore away while a setup is being made, and lets a setup go on after a refused one', async () => {
    const backups = stubBackups({ kind: 'damaged' });
    const api = await freshApi({ backups: () => backups.service });

    const [setup, meanwhile] = await Promise.all([
      setUp(api, setupBody()),
      restore(api, restoreBody()),
    ]);
    const refused = await restore(api, restoreBody());

    expect(setup.statusCode).toBe(200);
    expect([meanwhile.statusCode, errorCode(meanwhile)]).toEqual([409, 'SETUP_IN_PROGRESS']);
    expect([refused.statusCode, errorCode(refused)]).toEqual([422, 'BACKUP_DAMAGED']);
    expect(backups.requests).toHaveLength(1);
    // The setup is still unconfirmed, so another may replace it: the refused restore is no obstacle.
    expect((await setUp(api, setupBody())).statusCode).toBe(200);
  });

  it('turns both away once the server is set up', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });
    await sessionWith(api, await setUp(api, setupBody()));

    const listed = await api.app.inject({ method: 'GET', url: '/api/v1/setup/backups' });
    const restored = await restore(api, restoreBody());

    expect([listed.statusCode, restored.statusCode]).toEqual([409, 409]);
    expect([errorCode(listed), errorCode(restored)]).toEqual(['ALREADY_SET_UP', 'ALREADY_SET_UP']);
    expect(backups.requests).toEqual([]);
  });

  it('answers 503 until the backups run', async () => {
    const api = await freshApi();

    const listed = await api.app.inject({ method: 'GET', url: '/api/v1/setup/backups' });
    const restored = await restore(api, restoreBody());
    const uploaded = await upload(api);

    expect([listed.statusCode, restored.statusCode, uploaded.statusCode]).toEqual([503, 503, 503]);
  });

  it('takes in a backup a PC uploads with the setup code, in any case, and answers with it', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });

    const response = await upload(api, TEST_SETUP_CODE.toLowerCase());

    expect(response.statusCode).toBe(201);
    expect(uploadedBackup.parse(response.json())).toEqual({ backup: UPLOADED });
    expect(backups.uploads).toEqual([{ bytes: ARCHIVE, size: ARCHIVE.length }]);
    expect(deviceCredential(response)).toBeUndefined();
  });

  it('turns away a wrong code before it reads the file, and counts the code with the others', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });
    for (let attempt = 0; attempt < 9; attempt += 1) {
      expect((await restore(api, restoreBody(WRONG_CODE))).statusCode).toBe(401);
    }

    const wrong = await upload(api, WRONG_CODE);
    const right = await upload(api);

    expect([wrong.statusCode, errorCode(wrong)]).toEqual([401, 'INVALID_SETUP_CODE']);
    expect([right.statusCode, errorCode(right)]).toEqual([429, 'RATE_LIMITED']);
    expect(backups.uploads).toEqual([]);
  });

  it('turns an upload away once the server is set up', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });
    await sessionWith(api, await setUp(api, setupBody()));

    const response = await upload(api);

    expect([response.statusCode, errorCode(response)]).toEqual([409, 'ALREADY_SET_UP']);
    expect(backups.uploads).toEqual([]);
  });

  it.each([
    [{ kind: 'damaged' }, 422, 'BACKUP_DAMAGED'],
    [{ kind: 'before-setup' }, 422, 'BACKUP_BEFORE_SETUP'],
    [{ kind: 'too-new' }, 422, 'BACKUP_TOO_NEW'],
    [{ kind: 'no-space' }, 507, 'BACKUP_NO_SPACE'],
    [{ kind: 'exists' }, 409, 'BACKUP_EXISTS'],
    [{ kind: 'incomplete' }, 400, 'BAD_REQUEST'],
    [{ kind: 'pending' }, 409, 'CONFLICT'],
    [{ kind: 'stopped' }, 503, 'INTERNAL'],
    [{ kind: 'failed', error: new Error('The disk failed') }, 500, 'INTERNAL'],
  ] satisfies [ReceiveOutcome, number, string][])(
    'says why it takes an upload not in: %o',
    async (received, status, code) => {
      const backups = stubBackups(undefined, undefined, received);
      const api = await freshApi({ backups: () => backups.service });

      const response = await upload(api);

      expect([response.statusCode, errorCode(response)]).toEqual([status, code]);
    },
  );

  // Longer than the 10 s the client waits for an answer, so that a missing one fails as such.
  it(
    'reads the rest of a file it turns away part way, so that a browser, which sends all of it before it reads the answer, gets the answer',
    { timeout: 20_000 },
    async () => {
      const backups = stubBackups();
      // Reads a little, then turns it away, as when the disk fills.
      backups.service.receive = async (source) => {
        const chunks = source.iterator({ destroyOnReturn: false });
        await chunks.next();
        await chunks.return?.();
        return { kind: 'no-space' };
      };
      const api = await freshApi({ backups: () => backups.service });
      await api.app.listen({ port: 0, host: '127.0.0.1' });
      const { port } = api.app.server.address() as AddressInfo;

      const answer = await sentWhole(port, 16 * 1024 * 1024);

      expect(answer).toMatch(/^HTTP\/1\.1 507 /);
    },
  );

  it('takes a gzip file with its size, and the code in its header alone', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });

    const noCode = await upload(api, null);
    // A stream, which the injector sends without a Content-Length, as chunks.
    const noSize = await upload(api, TEST_SETUP_CODE, Readable.from([ARCHIVE]));
    const otherType = await api.app.inject({
      method: 'POST',
      url: '/api/v1/setup/backups',
      headers: { 'content-type': 'application/octet-stream', [SETUP_CODE_HEADER]: TEST_SETUP_CODE },
      payload: ARCHIVE,
    });

    expect([noCode.statusCode, errorCode(noCode)]).toEqual([400, 'VALIDATION_FAILED']);
    expect([noSize.statusCode, errorCode(noSize)]).toEqual([411, 'BAD_REQUEST']);
    expect([otherType.statusCode, errorCode(otherType)]).toEqual([415, 'BAD_REQUEST']);
    expect(backups.uploads).toEqual([]);
  });

  it.each([
    [{ kind: 'not-found' }, 404, 'NOT_FOUND'],
    [{ kind: 'damaged' }, 422, 'BACKUP_DAMAGED'],
    [{ kind: 'before-setup' }, 422, 'BACKUP_BEFORE_SETUP'],
    [{ kind: 'too-new' }, 422, 'BACKUP_TOO_NEW'],
    [{ kind: 'no-space' }, 507, 'BACKUP_NO_SPACE'],
    [{ kind: 'pending' }, 409, 'CONFLICT'],
    [{ kind: 'stopped' }, 503, 'INTERNAL'],
    [{ kind: 'failed', error: new Error('The disk failed') }, 500, 'INTERNAL'],
  ] satisfies [RestoreRequestOutcome, number, string][])(
    'says why it is not restored: %o',
    async (outcome, status, code) => {
      const backups = stubBackups(outcome);
      const api = await freshApi({ backups: () => backups.service });

      const response = await restore(api, restoreBody());

      expect(response.statusCode).toBe(status);
      expect(errorCode(response)).toBe(code);
      expect(deviceCredential(response)).toBeUndefined();
      expect(backups.restarts()).toBe(0);
    },
  );

  it('takes only a backup name, and a name for the PC', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });

    const responses = await Promise.all([
      restore(api, { ...restoreBody(), backup: '../motoservice.db' }),
      restore(api, { ...restoreBody(), device: { name: '  ' } }),
    ]);

    expect(responses.map((response) => response.statusCode)).toEqual([400, 400]);
    expect(responses.map(errorCode)).toEqual(['VALIDATION_FAILED', 'VALIDATION_FAILED']);
    expect(backups.requests).toEqual([]);
  });

  it('says whether the server runs in safe mode', async () => {
    const backups = stubBackups();
    const normal = await freshApi();
    const safe = await freshApi({ safeMode: true, backups: () => backups.service });

    const answers = await Promise.all(
      [normal, safe].map(async (api) =>
        setupState.parse((await api.app.inject({ method: 'GET', url: '/api/v1/setup' })).json()),
      ),
    );

    expect(answers).toEqual([
      { needed: true, safeMode: false },
      { needed: true, safeMode: true },
    ]);
  });
});
