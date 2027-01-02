import {
  errorResponse,
  session,
  setupBackups,
  setupState,
  uploadedBackup,
  type Backup,
} from '@motoservice/contracts';
import {
  applyMigrations,
  loadMigrations,
  MIGRATIONS_DIR,
  openDatabase,
  ormOf,
  planMigrations,
  schema,
} from '@motoservice/db';
import { DEFAULT_OWNER, PERMISSIONS, PRESETS } from '@motoservice/domain';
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
  addUser,
  buildFreshTestApi,
  buildTestApi,
  cookieHeaderOf,
  signedInAs,
  signedInAsDefaultOwner,
  TEST_NOW,
  TEST_PASSWORD,
  type FreshTestApi,
} from '../../testing.ts';
import { createDefaultSetup, DEFAULT_OWNER_NAME, DEFAULT_WORKSHOP, isSetUp } from './set-up.ts';

const PASSWORD = 'Owner-password-2026';

const CHROME_ON_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

/** What the screen that finishes the setup sends. */
function finishBody() {
  return {
    workshop: { name: ' Moto Garage ', timezone: 'europe/moscow' },
    owner: { displayName: ' Ivan Petrov ', login: ' Ivan.Petrov ', password: PASSWORD },
  };
}

const apis: FreshTestApi[] = [];

async function freshApi(options?: Parameters<typeof buildFreshTestApi>[0]) {
  const api = await buildFreshTestApi(options);
  apis.push(api);
  return api;
}

afterEach(async () => {
  await Promise.all(apis.splice(0).map((api) => api.app.close()));
});

function finish(api: { app: FreshTestApi['app'] }, cookie: string, body: unknown = finishBody()) {
  return api.app.inject({
    method: 'POST',
    url: '/api/v1/setup/finish',
    headers: { cookie },
    payload: body as Record<string, unknown>,
  });
}

function signIn(api: { app: FreshTestApi['app'] }, login: string, password: string) {
  return api.app.inject({
    method: 'POST',
    url: '/api/v1/auth/sign-in',
    payload: { login, password },
  });
}

function sessionOf(api: { app: FreshTestApi['app'] }, cookie: string) {
  return api.app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie } });
}

async function setupNeeded(api: { app: FreshTestApi['app'] }) {
  const response = await api.app.inject({ method: 'GET', url: '/api/v1/setup' });
  return setupState.parse(response.json()).needed;
}

const errorCode = (response: { json: () => unknown }) =>
  errorResponse.parse(response.json()).error.code;

/** Every value the database holds, as one text. */
function everything(api: FreshTestApi): string {
  const tables = api.db
    .prepare<[], { name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table'")
    .all();
  return JSON.stringify(tables.map(({ name }) => api.db.prepare(`SELECT * FROM "${name}"`).all()));
}

describe('a new server', () => {
  it('sets itself up with the owner admin, whose password is admin, and waits for the setup', async () => {
    const api = await freshApi();
    const orm = ormOf(api.db);

    expect(await setupNeeded(api)).toBe(true);
    expect(orm.select().from(schema.workshops).all()).toEqual([
      expect.objectContaining({ ...DEFAULT_WORKSHOP, currency: 'RUB', createdAt: TEST_NOW }),
    ]);
    const [owner, ...others] = orm.select().from(schema.users).all();
    expect(others).toEqual([]);
    expect(owner).toMatchObject({
      login: DEFAULT_OWNER.login,
      displayName: DEFAULT_OWNER_NAME,
      status: 'active',
      mustChangePassword: true,
      recoveryCodeHash: null,
    });
    expect(await verifyPassword(DEFAULT_OWNER.password, owner?.passwordHash ?? '')).toBe(true);
    const presets = orm
      .select({ preset: schema.permissionSets.preset })
      .from(schema.permissionSets)
      .orderBy(asc(schema.permissionSets.preset))
      .all();
    expect(presets.map((set) => set.preset)).toEqual([...PRESETS].sort());
    const actions = orm
      .select({ action: schema.auditLog.action, actorId: schema.auditLog.actorId })
      .from(schema.auditLog)
      .all();
    // Nobody is the author: the server set itself up.
    expect(actions).toEqual([
      { action: 'workshop.created', actorId: null },
      { action: 'user.created', actorId: null },
    ]);
  });

  it('sets up nothing more at a later start, nor on a server that has a workshop', async () => {
    const api = await freshApi();
    const other = await buildTestApi();
    await other.app.close();

    expect(await createDefaultSetup(api.db, TEST_NOW + 1)).toBe(false);
    expect(ormOf(api.db).select().from(schema.workshops).all()).toHaveLength(1);
    expect(ormOf(api.db).select().from(schema.users).all()).toHaveLength(1);
  });

  it('signs the owner in as admin / admin, who reaches only what finishing the setup needs', async () => {
    const api = await freshApi();

    const cookie = await signedInAsDefaultOwner(api, { 'user-agent': CHROME_ON_WINDOWS });
    const current = await sessionOf(api, cookie);
    const devices = await api.app.inject({
      method: 'GET',
      url: '/api/v1/devices',
      headers: { cookie },
    });
    const scanned = await api.app.inject({
      method: 'POST',
      url: '/api/v1/scan/resolve',
      headers: { cookie },
      payload: { code: 'MS1:wo:x' },
    });

    expect(current.statusCode).toBe(200);
    expect(session.parse(current.json())).toMatchObject({
      user: { login: DEFAULT_OWNER.login, displayName: DEFAULT_OWNER_NAME },
      passwordChangeRequired: true,
      permissions: expect.arrayContaining([...PERMISSIONS]) as unknown,
    });
    for (const refused of [devices, scanned]) {
      expect([refused.statusCode, errorCode(refused)]).toEqual([403, 'PASSWORD_CHANGE_REQUIRED']);
    }
  });
});

describe('POST /api/v1/setup/finish', () => {
  it("keeps the owner's new password, name and login, and the workshop's, and lets the owner in", async () => {
    const api = await freshApi();
    const cookie = await signedInAsDefaultOwner(api);

    const response = await finish(api, cookie);

    expect(response.statusCode).toBe(200);
    expect(session.parse(response.json())).toMatchObject({
      user: { login: 'ivan.petrov', displayName: 'Ivan Petrov' },
      workshop: { name: 'Moto Garage', timezone: 'Europe/Moscow', currency: 'RUB' },
      passwordChangeRequired: false,
    });
    expect(await setupNeeded(api)).toBe(false);
    // The same session goes on, now with nothing held back.
    const devices = await api.app.inject({
      method: 'GET',
      url: '/api/v1/devices',
      headers: { cookie },
    });
    expect(devices.statusCode).toBe(200);
    const [owner] = ormOf(api.db).select().from(schema.users).all();
    expect(owner).toMatchObject({ login: 'ivan.petrov', mustChangePassword: false, version: 2 });
    expect(await verifyPassword(PASSWORD, owner?.passwordHash ?? '')).toBe(true);
    expect((await signIn(api, DEFAULT_OWNER.login, DEFAULT_OWNER.password)).statusCode).toBe(401);
    expect((await signIn(api, 'IVAN.PETROV', PASSWORD)).statusCode).toBe(200);
    const actions = ormOf(api.db)
      .select({ action: schema.auditLog.action, actorId: schema.auditLog.actorId })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.actorId, owner?.id ?? ''))
      .all()
      .map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(['setup.finished', 'user.password_changed']));
    expect(everything(api)).not.toContain(PASSWORD);
  });

  it('revokes the other browsers the default password paired, and ends their sessions', async () => {
    const api = await freshApi();
    const here = await signedInAsDefaultOwner(api);
    const elsewhere = await signedInAsDefaultOwner(api);

    expect((await finish(api, here)).statusCode).toBe(200);

    expect((await sessionOf(api, here)).statusCode).toBe(200);
    const revoked = await sessionOf(api, elsewhere);
    expect([revoked.statusCode, errorCode(revoked)]).toEqual([401, 'DEVICE_NOT_PAIRED']);
    const devices = ormOf(api.db).select().from(schema.devices).all();
    expect(devices.map((device) => device.revokedAt === null).sort()).toEqual([false, true]);
    const gone = devices.find((device) => device.revokedAt !== null);
    expect(gone).toMatchObject({ revokedAt: TEST_NOW, version: 2 });
    expect(
      ormOf(api.db)
        .select({ action: schema.auditLog.action, entityId: schema.auditLog.entityId })
        .from(schema.auditLog)
        .where(eq(schema.auditLog.action, 'device.revoked'))
        .all(),
    ).toEqual([{ action: 'device.revoked', entityId: gone?.id }]);
    const sessions = ormOf(api.db).select().from(schema.sessions).all();
    expect(sessions.filter((row) => row.endedAt === null)).toHaveLength(1);
  });

  it('is refused once the setup is finished, and to a user who need not change the password', async () => {
    const api = await freshApi();
    const cookie = await signedInAsDefaultOwner(api);
    await finish(api, cookie);
    const setUp = await buildTestApi();
    const owner = await signedInAs(setUp, { login: 'owner', presets: ['owner'] });

    const again = await finish(api, cookie);
    const inUse = await setUp.app.inject({
      method: 'POST',
      url: '/api/v1/setup/finish',
      headers: owner,
      payload: finishBody(),
    });
    await setUp.app.close();

    expect([again.statusCode, errorCode(again)]).toEqual([409, 'ALREADY_SET_UP']);
    expect([inUse.statusCode, errorCode(inUse)]).toEqual([409, 'ALREADY_SET_UP']);
  });

  it('is refused to a user who may not manage users, though they have a temporary password', async () => {
    const api = await freshApi();
    // No route adds one before the setup is done, but a database may hold one.
    const { id: workshopId } = api.db.prepare('SELECT id FROM workshops').get() as { id: string };
    await addUser(api.db, workshopId, {
      login: 'mechanic',
      presets: ['mechanic'],
      mustChangePassword: true,
    });
    const signedIn = await signIn(api, 'mechanic', TEST_PASSWORD);
    expect(signedIn.statusCode).toBe(200);
    const before = everything(api);

    const response = await finish(api, cookieHeaderOf(signedIn));

    expect([response.statusCode, errorCode(response)]).toEqual([403, 'FORBIDDEN']);
    expect(await setupNeeded(api)).toBe(true);
    expect(everything(api)).toBe(before);
  });

  it('checks the time zone, the login and the password, and changes nothing otherwise', async () => {
    const api = await freshApi();
    const cookie = await signedInAsDefaultOwner(api);
    const body = finishBody();

    const answers = await Promise.all([
      finish(api, cookie, { ...body, workshop: { ...body.workshop, timezone: 'Mars/Olympus' } }),
      finish(api, cookie, { ...body, owner: { ...body.owner, login: 'two words' } }),
      finish(api, cookie, { ...body, owner: { ...body.owner, password: 'short' } }),
    ]);

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual([
      [400, 'VALIDATION_FAILED'],
      [400, 'VALIDATION_FAILED'],
      [400, 'VALIDATION_FAILED'],
    ]);
    expect(await setupNeeded(api)).toBe(true);
  });

  it('refuses a login another user has', async () => {
    const api = await freshApi();
    const [workshop] = ormOf(api.db).select().from(schema.workshops).all();
    await addUser(api.db, workshop?.id ?? '', { login: 'ivan.petrov' });
    // Still waiting for the setup: that user too must choose a password first.
    ormOf(api.db)
      .update(schema.users)
      .set({ mustChangePassword: true })
      .where(eq(schema.users.login, 'ivan.petrov'))
      .run();
    const cookie = await signedInAsDefaultOwner(api);

    const response = await finish(api, cookie);

    expect([response.statusCode, errorCode(response)]).toEqual([409, 'CONFLICT']);
    expect(await setupNeeded(api)).toBe(true);
  });

  it('finishes it once, of two sent at once', async () => {
    const api = await freshApi();
    const cookie = await signedInAsDefaultOwner(api);

    const answers = await Promise.all([finish(api, cookie), finish(api, cookie)]);

    expect(answers.map((response) => response.statusCode).sort()).toEqual([200, 409]);
  });

  it('is not served in safe mode, which only restores a backup', async () => {
    const api = await freshApi({ safeMode: true });
    const cookie = await signedInAsDefaultOwner(api);

    const response = await finish(api, cookie);

    expect([response.statusCode, errorCode(response)]).toEqual([503, 'SAFE_MODE']);
  });
});

describe('isSetUp', () => {
  it('is true once someone chose a password', async () => {
    const api = await freshApi();
    const cookie = await signedInAsDefaultOwner(api);

    expect(isSetUp(api.db)).toBe(false);
    await finish(api, cookie);
    expect(isSetUp(api.db)).toBe(true);
  });

  it('stays true when every password is temporary since, given the finish or a recovery code (AC 10)', async () => {
    const api = await freshApi();
    const cookie = await signedInAsDefaultOwner(api);
    await finish(api, cookie);
    // Every password temporary, as after owners reset each other's, or a restore brought resets.
    api.db.prepare('UPDATE users SET must_change_password = 1').run();

    expect(isSetUp(api.db)).toBe(true);
    const setup = await api.app.inject({ method: 'GET', url: '/api/v1/setup' });
    expect(setup.json()).toMatchObject({ needed: false });

    // A server set up before #93 recorded no finish, but gave its owner a recovery code.
    const older = await freshApi();
    expect(isSetUp(older.db)).toBe(false);
    older.db.prepare("UPDATE users SET recovery_code_hash = 'recovery-hash'").run();
    expect(isSetUp(older.db)).toBe(true);
  });

  it('reads a database from before the default owner as set up once it holds a workshop', () => {
    const db = openDatabase(':memory:');
    const older = loadMigrations(MIGRATIONS_DIR).filter(({ tag }) => tag < '0005');
    applyMigrations(db, planMigrations(db, older), TEST_NOW);
    try {
      expect(isSetUp(db)).toBe(false);
      db.prepare(
        "INSERT INTO workshops (id, name, timezone, currency, created_at, updated_at) VALUES ('w1', 'Synthetic Workshop', 'Europe/Moscow', 'RUB', 0, 0)",
      ).run();
      expect(isSetUp(db)).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe('POST /api/v1/setup, which a setup code took', () => {
  it('is refused, and changes nothing', async () => {
    const api = await freshApi();

    const response = await api.app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: {
        code: '7KQ4-M2XD-9H3B',
        ...finishBody(),
        device: { name: 'Front desk' },
      },
    });

    expect([response.statusCode, errorCode(response)]).toEqual([409, 'ALREADY_SET_UP']);
    expect(await setupNeeded(api)).toBe(true);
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
    carryOver: null,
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
  function sentWhole(port: number, size: number, cookie: string): Promise<string | undefined> {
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
            `Cookie: ${cookie}`,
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

  /** Uploads FILE, as the restore page sends it, in the browser whose cookies are COOKIE. */
  function upload(api: FreshTestApi, cookie: string, file: Buffer | Readable = ARCHIVE) {
    return api.app.inject({
      method: 'POST',
      url: '/api/v1/setup/backups',
      headers: { 'content-type': 'application/gzip', cookie },
      payload: file,
    });
  }

  function restoreBody(backup = NEWEST.name): { backup: string; device?: { name: string } } {
    return { backup, device: { name: ' Office PC ' } };
  }

  function restore(api: FreshTestApi, cookie: string, body = restoreBody()) {
    return api.app.inject({
      method: 'POST',
      url: '/api/v1/setup/restore',
      headers: { cookie, 'user-agent': CHROME_ON_WINDOWS },
      payload: body,
    });
  }

  function listed(api: FreshTestApi, cookie: string) {
    return api.app.inject({ method: 'GET', url: '/api/v1/setup/backups', headers: { cookie } });
  }

  /** The device credential a response sets as a cookie; undefined when it sets none. */
  function deviceCredential(response: { headers: Record<string, unknown> }): string | undefined {
    return cookieHeaderOf(response)
      .split('; ')
      .find((cookie) => cookie.startsWith(`${DEVICE_COOKIE}=`))
      ?.slice(DEVICE_COOKIE.length + 1);
  }

  it('lists the backups the server keeps, and the latest restore, to anyone', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });
    const cookie = await signedInAsDefaultOwner(api);

    const response = await listed(api, cookie);
    // Such as a page that asked for a restore, with the device cookie the restore gave it, which
    // this server doesn't know once the restore failed.
    const unknownDevice = await listed(api, `${DEVICE_COOKIE}=a-credential-of-the-backup`);
    const unpaired = await api.app.inject({ method: 'GET', url: '/api/v1/setup/backups' });

    expect(response.statusCode).toBe(200);
    expect(setupBackups.parse(response.json())).toEqual({
      backups: [NEWEST, OLDER],
      lastRestore: {
        at: LAST_RESTORE.at,
        backupName: OLDER.name,
        backupCreatedAt: OLDER.createdAt,
        outcome: 'failed',
        reason: 'failed',
        carryOver: null,
      },
    });
    expect(unknownDevice.json()).toEqual(response.json());
    expect(unpaired.json()).toEqual(response.json());
  });

  it('restores a backup, and the PC becomes a device of the restored data', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });
    const cookie = await signedInAsDefaultOwner(api);

    const response = await restore(api, cookie);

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
  });

  it('names the PC by its browser and system, when the request names it not', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });
    const cookie = await signedInAsDefaultOwner(api);

    const response = await restore(api, cookie, { backup: NEWEST.name });

    expect(response.statusCode).toBe(202);
    expect(backups.requests.map((request) => request.newDevice?.name)).toEqual([
      'Chrome · Windows',
    ]);
  });

  it('restores or finishes the setup, one at a time, and finishes it no more once a restore is taken', async () => {
    // The check of the backup takes a while, as a real one does.
    let check!: () => void;
    const backups = stubBackups(
      { kind: 'requested' },
      new Promise<void>((resolve) => (check = resolve)),
    );
    const api = await freshApi({ backups: () => backups.service });
    const cookie = await signedInAsDefaultOwner(api);

    const restoring = restore(api, cookie);
    await vi.waitFor(() => expect(backups.requests).toHaveLength(1));
    const meanwhile = await finish(api, cookie);
    const alongside = await restore(api, cookie);
    check();
    const taken = await restoring;
    const after = await finish(api, cookie);
    const again = await restore(api, cookie);

    expect([meanwhile.statusCode, errorCode(meanwhile)]).toEqual([409, 'SETUP_IN_PROGRESS']);
    // The first may yet be refused: the PC that asked alongside is to try again, not to wait for
    // a restart that may never come.
    expect([alongside.statusCode, errorCode(alongside)]).toEqual([409, 'SETUP_IN_PROGRESS']);
    expect(taken.statusCode).toBe(202);
    expect([after.statusCode, errorCode(after)]).toEqual([409, 'SETUP_IN_PROGRESS']);
    // Taken, it is under way, as the backups screen says of one: the page waits for the restart.
    expect([again.statusCode, errorCode(again)]).toEqual([409, 'CONFLICT']);
    expect(backups.requests).toHaveLength(1);
    expect(await setupNeeded(api)).toBe(true);
  });

  it('turns a restore away while the setup is being finished, and lets it finish after a refused one', async () => {
    const backups = stubBackups({ kind: 'damaged' });
    const api = await freshApi({ backups: () => backups.service });
    const cookie = await signedInAsDefaultOwner(api);

    const refused = await restore(api, cookie);
    const [finished, meanwhile] = await Promise.all([finish(api, cookie), restore(api, cookie)]);

    expect([refused.statusCode, errorCode(refused)]).toEqual([422, 'BACKUP_DAMAGED']);
    expect(finished.statusCode).toBe(200);
    expect([meanwhile.statusCode, errorCode(meanwhile)]).toEqual([409, 'SETUP_IN_PROGRESS']);
    expect(backups.requests).toHaveLength(1);
  });

  it('turns all of it away once the server is set up', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });
    const cookie = await signedInAsDefaultOwner(api);
    expect((await finish(api, cookie)).statusCode).toBe(200);

    const answers = await Promise.all([
      listed(api, cookie),
      restore(api, cookie),
      upload(api, cookie),
    ]);

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual([
      [409, 'ALREADY_SET_UP'],
      [409, 'ALREADY_SET_UP'],
      [409, 'ALREADY_SET_UP'],
    ]);
    expect(backups.requests).toEqual([]);
    expect(backups.uploads).toEqual([]);
  });

  it('answers 503 until the backups run', async () => {
    const api = await freshApi();
    const cookie = await signedInAsDefaultOwner(api);

    const answers = await Promise.all([
      listed(api, cookie),
      restore(api, cookie),
      upload(api, cookie),
    ]);

    expect(answers.map((response) => response.statusCode)).toEqual([503, 503, 503]);
  });

  it('takes in a backup the owner uploads, and answers with it', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });
    const cookie = await signedInAsDefaultOwner(api);

    const response = await upload(api, cookie);

    expect(response.statusCode).toBe(201);
    expect(uploadedBackup.parse(response.json())).toEqual({ backup: UPLOADED });
    expect(backups.uploads).toEqual([{ bytes: ARCHIVE, size: ARCHIVE.length }]);
    expect(deviceCredential(response)).toBeUndefined();
  });

  it('turns away an upload from a browser that is not signed in, before it reads the file', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });

    const response = await upload(api, '');

    expect([response.statusCode, errorCode(response)]).toEqual([401, 'DEVICE_NOT_PAIRED']);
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
      const cookie = await signedInAsDefaultOwner(api);

      const response = await upload(api, cookie);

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
      const cookie = await signedInAsDefaultOwner(api);
      await api.app.listen({ port: 0, host: '127.0.0.1' });
      const { port } = api.app.server.address() as AddressInfo;

      const answer = await sentWhole(port, 16 * 1024 * 1024, cookie);

      expect(answer).toMatch(/^HTTP\/1\.1 507 /);
    },
  );

  it('takes a gzip file with its size', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });
    const cookie = await signedInAsDefaultOwner(api);

    // A stream, which the injector sends without a Content-Length, as chunks.
    const noSize = await upload(api, cookie, Readable.from([ARCHIVE]));
    const otherType = await api.app.inject({
      method: 'POST',
      url: '/api/v1/setup/backups',
      headers: { 'content-type': 'application/octet-stream', cookie },
      payload: ARCHIVE,
    });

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
      const cookie = await signedInAsDefaultOwner(api);

      const response = await restore(api, cookie);

      expect(response.statusCode).toBe(status);
      expect(errorCode(response)).toBe(code);
      expect(deviceCredential(response)).toBeUndefined();
      expect(backups.restarts()).toBe(0);
    },
  );

  it('takes only a backup name, and a name for the PC', async () => {
    const backups = stubBackups();
    const api = await freshApi({ backups: () => backups.service });
    const cookie = await signedInAsDefaultOwner(api);

    const responses = await Promise.all([
      restore(api, cookie, { ...restoreBody(), backup: '../motoservice.db' }),
      restore(api, cookie, { ...restoreBody(), device: { name: '  ' } }),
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

  it('in safe mode, restores what a browser signed in as admin on the empty database asks for', async () => {
    const backups = stubBackups();
    const api = await freshApi({ safeMode: true, backups: () => backups.service });
    const cookie = await signedInAsDefaultOwner(api);

    const list = await listed(api, cookie);
    const restored = await restore(api, cookie);

    expect(list.statusCode).toBe(200);
    expect(restored.statusCode).toBe(202);
    expect(backups.requests).toHaveLength(1);
  });
});
