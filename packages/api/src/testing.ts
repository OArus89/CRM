// Helpers for tests of the API and of the server: a migrated database in memory, with workshops,
// devices, users and sessions in it, and a ready API instance. Exported as @motoservice/api/testing;
// the server bundle never imports it.
import {
  applyMigrations,
  loadMigrations,
  MIGRATIONS_DIR,
  newId,
  openDatabase,
  ormOf,
  planMigrations,
  schema,
  type Sqlite,
} from '@motoservice/db';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerApi } from './app.ts';
import type { BackupService, PairingInfo, SetupCode } from './options.ts';
import type { RouteRecord } from './platform/access.ts';
import { DEFAULT_AUTH_SETTINGS, type AuthSettings } from './platform/auth/caller.ts';
import { DEVICE_HEADER, SESSION_HEADER } from './platform/auth/credentials.ts';
import { hashPassword, hashToken, newToken } from './platform/auth/secrets.ts';
import { normalizeLogin, type PermissionCode, type Preset } from '@motoservice/domain';

export const TEST_SERVER_VERSION = '1.4.0-canary.7';
export const TEST_APP = {
  versionCode: 10_400_007,
  versionName: '1.4.0-canary.7',
  sha256: 'ab'.repeat(32),
} as const;

/** 2026-12-30 12:00 UTC: the time tests start at. */
export const TEST_NOW = Date.UTC(2026, 11, 30, 12);

/** The password of every test user unless a test gives another. Synthetic, like all test data. */
export const TEST_PASSWORD = 'correct horse battery staple';

/** The setup code of a test server that is not set up yet. */
export const TEST_SETUP_CODE = '7KQ4-M2XD-9H3B';

/** A database in memory with every committed migration applied. */
export function migratedDatabase(): Sqlite {
  const db = openDatabase(':memory:');
  applyMigrations(db, planMigrations(db, loadMigrations(MIGRATIONS_DIR)), TEST_NOW);
  return db;
}

/** Adds a workshop and returns its ID. */
export function addWorkshop(db: Sqlite, name = 'Test workshop'): string {
  const id = newId(TEST_NOW);
  ormOf(db)
    .insert(schema.workshops)
    .values({
      id,
      name,
      timezone: 'Europe/Moscow',
      currency: 'RUB',
      createdAt: TEST_NOW,
      updatedAt: TEST_NOW,
    })
    .run();
  return id;
}

/** A paired device, and the credential only it holds. */
export interface TestDevice {
  readonly id: string;
  readonly credential: string;
}

export function addDevice(
  db: Sqlite,
  workshopId: string,
  device: { readonly kind?: 'pc' | 'phone'; readonly revokedAt?: number } = {},
): TestDevice {
  const id = newId(TEST_NOW);
  const credential = newToken();
  ormOf(db)
    .insert(schema.devices)
    .values({
      id,
      workshopId,
      kind: device.kind ?? 'pc',
      name: `Test ${device.kind ?? 'pc'}`,
      credentialHash: hashToken(credential),
      revokedAt: device.revokedAt ?? null,
      createdAt: TEST_NOW,
      updatedAt: TEST_NOW,
    })
    .run();
  return { id, credential };
}

/** scrypt is slow on purpose, so the test password is hashed once. */
let testPasswordHash: Promise<string> | undefined;

/**
 * Adds a user who holds the given presets, plus a set the workshop made with the given
 * permissions, if any.
 */
export async function addUser(
  db: Sqlite,
  workshopId: string,
  user: {
    readonly login: string;
    readonly password?: string;
    readonly presets?: readonly Preset[];
    readonly permissions?: readonly string[];
    readonly status?: 'active' | 'deactivated';
  },
): Promise<string> {
  const passwordHash =
    user.password === undefined
      ? await (testPasswordHash ??= hashPassword(TEST_PASSWORD))
      : await hashPassword(user.password);
  const orm = ormOf(db);
  const id = newId(TEST_NOW);
  const stamps = { createdAt: TEST_NOW, updatedAt: TEST_NOW };
  orm
    .insert(schema.users)
    .values({
      id,
      workshopId,
      login: normalizeLogin(user.login),
      displayName: user.login,
      passwordHash,
      status: user.status ?? 'active',
      ...stamps,
    })
    .run();
  const sets: string[] = [];
  for (const preset of user.presets ?? []) {
    let setId = presetSetId(db, workshopId, preset);
    if (setId === undefined) {
      setId = newId(TEST_NOW);
      orm
        .insert(schema.permissionSets)
        .values({ id: setId, workshopId, preset, ...stamps })
        .run();
    }
    sets.push(setId);
  }
  if (user.permissions !== undefined) {
    const setId = newId(TEST_NOW);
    orm
      .insert(schema.permissionSets)
      .values({ id: setId, workshopId, name: `Set of ${user.login}`, ...stamps })
      .run();
    for (const permission of user.permissions) {
      orm
        .insert(schema.permissionSetPermissions)
        .values({ workshopId, permissionSetId: setId, permission })
        .run();
    }
    sets.push(setId);
  }
  for (const permissionSetId of sets) {
    orm.insert(schema.userPermissionSets).values({ workshopId, userId: id, permissionSetId }).run();
  }
  return id;
}

function presetSetId(db: Sqlite, workshopId: string, preset: Preset): string | undefined {
  return db
    .prepare<[string, string], { id: string }>(
      'SELECT id FROM permission_sets WHERE workshop_id = ? AND preset = ?',
    )
    .get(workshopId, preset)?.id;
}

/** Opens a session for a user on a device, as signing in would, and returns its token. */
export function openSession(
  db: Sqlite,
  session: {
    readonly workshopId: string;
    readonly userId: string;
    readonly deviceId: string;
    readonly at?: number;
  },
  settings: AuthSettings = DEFAULT_AUTH_SETTINGS,
): string {
  const token = newToken();
  const at = session.at ?? TEST_NOW;
  ormOf(db)
    .insert(schema.sessions)
    .values({
      id: newId(at),
      workshopId: session.workshopId,
      userId: session.userId,
      deviceId: session.deviceId,
      tokenHash: hashToken(token),
      createdAt: at,
      lastSeenAt: at,
      expiresAt: at + settings.sessionMaxMs,
    })
    .run();
  return token;
}

/** The headers the app sends: its device credential and, once signed in, its session token. */
export function credentialHeaders(
  device: TestDevice,
  sessionToken?: string,
): Record<string, string> {
  return {
    [DEVICE_HEADER]: device.credential,
    ...(sessionToken !== undefined && { [SESSION_HEADER]: sessionToken }),
  };
}

/** The API's clock in a test, which the test moves on. */
export interface TestClock {
  now: number;
}

export interface TestApi {
  readonly app: FastifyInstance;
  readonly routes: readonly RouteRecord[];
  readonly db: Sqlite;
  readonly workshopId: string;
  readonly clock: TestClock;
}

/** How a new device finds the test server (architecture §7.3, §7.4). */
export const TEST_PAIRING: PairingInfo = {
  caFingerprint:
    'AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89',
  bootstrapUrl: 'http://192.168.1.10:8088/',
  qrText: (code) => `http://192.168.1.10:8088/#v=1&ca=abcd&p=8443&h=192.168.1.10&c=${code}`,
};

/** A ready API instance for `inject()` tests, with a database that holds one workshop. */
export async function buildTestApi(
  options: {
    readonly auth?: Partial<AuthSettings>;
    /** How new devices find the server; TEST_PAIRING unless given. */
    readonly pairing?: () => PairingInfo | undefined;
    /** The backups; none unless given. */
    readonly backups?: () => BackupService | undefined;
  } = {},
): Promise<TestApi> {
  const db = migratedDatabase();
  const workshopId = addWorkshop(db);
  const clock: TestClock = { now: TEST_NOW };
  const app = Fastify();
  const routes = await registerApi(app, {
    serverVersion: TEST_SERVER_VERSION,
    latestApp: TEST_APP,
    database: db,
    auth: options.auth,
    clock: () => clock.now,
    pairing: options.pairing ?? (() => TEST_PAIRING),
    backups: options.backups,
  });
  app.addHook('onClose', () => db.close());
  await app.ready();
  return { app, routes, db, workshopId, clock };
}

/** A test API for a server that is not set up yet, and how often its setup code was spent. */
export interface FreshTestApi {
  readonly app: FastifyInstance;
  readonly routes: readonly RouteRecord[];
  readonly db: Sqlite;
  readonly clock: TestClock;
  readonly spent: () => number;
}

/**
 * A ready API instance for a server that is not set up yet: its database holds no workshop, and
 * SETUP_CODE sets it up, unless it is null. SPEND stands in for removing the code's file. In SAFE_MODE
 * it is a server that found its database damaged, as its empty one stands in for it.
 */
export async function buildFreshTestApi(
  options: {
    readonly setupCode?: string | null;
    readonly spend?: () => Promise<void>;
    /** The backups; none unless given. */
    readonly backups?: () => BackupService | undefined;
    readonly safeMode?: boolean;
  } = {},
): Promise<FreshTestApi> {
  const db = migratedDatabase();
  const clock: TestClock = { now: TEST_NOW };
  let spent = 0;
  const code = options.setupCode === undefined ? TEST_SETUP_CODE : options.setupCode;
  const setupCode: SetupCode | undefined =
    code === null
      ? undefined
      : {
          code,
          spend: () => {
            spent += 1;
            return options.spend?.() ?? Promise.resolve();
          },
        };
  const app = Fastify();
  const routes = await registerApi(app, {
    serverVersion: TEST_SERVER_VERSION,
    latestApp: TEST_APP,
    database: db,
    setupCode,
    clock: () => clock.now,
    backups: options.backups,
    safeMode: options.safeMode,
  });
  app.addHook('onClose', () => db.close());
  await app.ready();
  return { app, routes, db, clock, spent: () => spent };
}

/** A user who holds PRESETS, signed in on a new device: the headers their requests carry. */
export async function signedInAs(
  api: TestApi,
  user: {
    readonly login: string;
    readonly presets?: readonly Preset[];
    readonly permissions?: readonly PermissionCode[];
  },
): Promise<Record<string, string>> {
  const userId = await addUser(api.db, api.workshopId, user);
  const device = addDevice(api.db, api.workshopId);
  const token = openSession(api.db, {
    workshopId: api.workshopId,
    userId,
    deviceId: device.id,
    at: api.clock.now,
  });
  return credentialHeaders(device, token);
}
