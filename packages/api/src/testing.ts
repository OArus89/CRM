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
  transaction,
  type Sqlite,
} from '@motoservice/db';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerApi } from './app.ts';
import { createDefaultSetup } from './modules/setup/set-up.ts';
import type { BackupService, PairingInfo } from './options.ts';
import type { RouteRecord } from './platform/access.ts';
import { DEFAULT_AUTH_SETTINGS, type AuthSettings } from './platform/auth/caller.ts';
import { DEVICE_HEADER, SESSION_HEADER } from './platform/auth/credentials.ts';
import { hashPassword, hashToken, newToken } from './platform/auth/secrets.ts';
import {
  DEFAULT_OWNER,
  ENGINE_HOURS_UNIT,
  lineAmounts,
  nameKey,
  normalizeLogin,
  orderSums,
  phoneKey,
  PRESETS,
  registrationKey,
  singleLine,
  titleKey,
  vinKey,
  WORK_ORDER_COUNTER,
  type MileageUnit,
  type PermissionCode,
  type Preset,
  type ReadingType,
  type UserStatus,
  type VehicleCategory,
  type WorkOrderItemKind,
  type WorkOrderStatus,
} from '@motoservice/domain';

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
  device: {
    readonly kind?: 'pc' | 'phone';
    /** As the devices list shows it: Test pc or Test phone unless given. */
    readonly name?: string;
    readonly revokedAt?: number;
  } = {},
): TestDevice {
  const id = newId(TEST_NOW);
  const credential = newToken();
  ormOf(db)
    .insert(schema.devices)
    .values({
      id,
      workshopId,
      kind: device.kind ?? 'pc',
      name: device.name ?? `Test ${device.kind ?? 'pc'}`,
      credentialHash: hashToken(credential),
      revokedAt: device.revokedAt ?? null,
      createdAt: TEST_NOW,
      updatedAt: TEST_NOW,
    })
    .run();
  return { id, credential };
}

/** What a test client may set; the rest gets synthetic values. */
export interface TestClient {
  readonly type?: 'individual' | 'organization';
  readonly name?: string;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly notes?: string | null;
  readonly archivedAt?: number | null;
  readonly createdAt?: number;
}

/** Adds a client, with the keys the server would compute, and returns its ID. */
export function addClient(db: Sqlite, workshopId: string, client: TestClient = {}): string {
  const id = newId(client.createdAt ?? TEST_NOW);
  // As the server stores them: the name trimmed, a blank phone as none.
  const name = (client.name ?? 'Test Client').trim();
  const phone = client.phone?.trim() ? client.phone.trim() : null;
  ormOf(db)
    .insert(schema.clients)
    .values({
      id,
      workshopId,
      type: client.type ?? 'individual',
      name,
      nameKey: nameKey(name),
      phone,
      phoneKey: phone === null ? null : phoneKey(phone),
      email: client.email ?? null,
      notes: client.notes ?? null,
      archivedAt: client.archivedAt ?? null,
      createdAt: client.createdAt ?? TEST_NOW,
      updatedAt: client.createdAt ?? TEST_NOW,
    })
    .run();
  return id;
}

/** What a test vehicle may set; the rest gets synthetic values. */
export interface TestVehicle {
  readonly category?: VehicleCategory;
  readonly make?: string | null;
  readonly model?: string | null;
  readonly year?: number | null;
  readonly vin?: string | null;
  readonly registration?: string | null;
  readonly mileageUnit?: MileageUnit;
  readonly archivedAt?: number | null;
  readonly createdAt?: number;
}

/** Adds a vehicle of a client, with the keys the server would compute, and returns its ID. */
export function addVehicle(
  db: Sqlite,
  workshopId: string,
  clientId: string,
  vehicle: TestVehicle = {},
): string {
  const id = newId(vehicle.createdAt ?? TEST_NOW);
  const make = vehicle.make === undefined ? 'Honda' : vehicle.make;
  const model = vehicle.model === undefined ? 'CB500X' : vehicle.model;
  const vin = vehicle.vin?.toUpperCase() ?? null;
  const registration = vehicle.registration?.toUpperCase() ?? null;
  ormOf(db)
    .insert(schema.vehicles)
    .values({
      id,
      workshopId,
      clientId,
      category: vehicle.category ?? 'motorcycle',
      make,
      model,
      titleKey: titleKey(make, model),
      year: vehicle.year ?? null,
      vin,
      vinKey: vin === null ? null : vinKey(vin),
      registration,
      registrationKey: registration === null ? null : registrationKey(registration),
      mileageUnit: vehicle.mileageUnit ?? 'km',
      archivedAt: vehicle.archivedAt ?? null,
      createdAt: vehicle.createdAt ?? TEST_NOW,
      updatedAt: vehicle.createdAt ?? TEST_NOW,
    })
    .run();
  return id;
}

/** What a test reading may set; a mileage reading in km unless given. */
export interface TestReading {
  readonly type?: ReadingType;
  readonly value: number;
  readonly unit?: 'km' | 'mi' | typeof ENGINE_HOURS_UNIT;
  readonly takenOn: string;
  readonly reason?: string | null;
  readonly createdAt?: number;
  /** The work order it was entered with; by hand unless given. */
  readonly workOrderId?: string;
}

/** Adds a reading of a vehicle, entered by a user, and returns its ID. */
export function addReading(
  db: Sqlite,
  workshopId: string,
  vehicleId: string,
  authorId: string,
  reading: TestReading,
): string {
  const type = reading.type ?? 'mileage';
  const id = newId(reading.createdAt ?? TEST_NOW);
  ormOf(db)
    .insert(schema.vehicleReadings)
    .values({
      id,
      workshopId,
      vehicleId,
      type,
      value: reading.value,
      unit: reading.unit ?? (type === 'mileage' ? 'km' : ENGINE_HOURS_UNIT),
      takenOn: reading.takenOn,
      ...(reading.workOrderId === undefined
        ? { sourceType: 'manual' }
        : { sourceType: 'work_order', sourceId: reading.workOrderId }),
      reason: reading.reason ?? null,
      authorId,
      createdAt: reading.createdAt ?? TEST_NOW,
    })
    .run();
  return id;
}

/** What a test service may set; the rest gets synthetic values. */
export interface TestService {
  readonly name?: string;
  readonly category?: string | null;
  readonly description?: string | null;
  /** In minor units: 1 500,00 unless given. */
  readonly price?: number;
  /** A code of SERVICE_UNITS, or any other, as a newer release might store. */
  readonly unit?: string;
  readonly archivedAt?: number | null;
  readonly createdAt?: number;
}

/** How many services the factory has named itself. */
let servicesNamed = 0;

/**
 * Adds a service to the price list, with the keys the server would compute, and returns its ID.
 * Without a name, it gets one of its own: two active services in one category never share one.
 */
export function addService(db: Sqlite, workshopId: string, service: TestService = {}): string {
  const id = newId(service.createdAt ?? TEST_NOW);
  if (service.name === undefined) servicesNamed += 1;
  // As the server stores them: the name and the category on one line, a category that folds to
  // nothing as none, the spelling of another service with the same category key, and a blank
  // description as none.
  const name = singleLine(service.name ?? `Test service ${servicesNamed}`);
  const typed =
    service.category === undefined || service.category === null ? '' : singleLine(service.category);
  const categoryKey = nameKey(typed);
  const category =
    categoryKey === ''
      ? null
      : (db
          .prepare<[string, string], { category: string }>(
            'SELECT category FROM services WHERE workshop_id = ? AND category_key = ? LIMIT 1',
          )
          .get(workshopId, categoryKey)?.category ?? typed);
  const description =
    service.description === undefined ||
    service.description === null ||
    service.description.trim() === ''
      ? null
      : service.description;
  ormOf(db)
    .insert(schema.services)
    .values({
      id,
      workshopId,
      name,
      nameKey: nameKey(name),
      category,
      categoryKey,
      description,
      price: service.price ?? 150_000,
      unit: service.unit ?? 'service',
      archivedAt: service.archivedAt ?? null,
      createdAt: service.createdAt ?? TEST_NOW,
      updatedAt: service.createdAt ?? TEST_NOW,
    })
    .run();
  return id;
}

/** What a test line may set; a labor line typed by hand, 1 × 1,500.00, unless given. */
export interface TestWorkOrderItem {
  readonly kind?: WorkOrderItemKind;
  /** The service of a labor line from the price list; none unless given. */
  readonly serviceId?: string;
  readonly name?: string;
  /** A code of ITEM_UNITS, or any other, as a newer release might store. */
  readonly unit?: string;
  /** In thousandths: 1 unit unless given. */
  readonly quantity?: number;
  /** In minor units: 1,500.00 unless given; null for a line without a price. */
  readonly price?: number | null;
  readonly discountBp?: number;
  readonly comment?: string | null;
  readonly performerId?: string | null;
  readonly createdAt?: number;
}

/** What a test work order may set; an accepted repair order unless given. */
export interface TestWorkOrder {
  readonly clientId: string;
  /** A vehicle of the client, as create_work_order checks (WO-003). */
  readonly vehicleId: string;
  /** The user who created it. */
  readonly createdBy: string;
  /** A code of WORK_ORDER_TYPES, or any other, as a newer release might store. */
  readonly type?: string;
  readonly status?: WorkOrderStatus;
  /** For an order on hold, the status it was held from: accepted unless given. */
  readonly heldFrom?: WorkOrderStatus;
  /** The reason of an order on hold or cancelled, in its status history. */
  readonly reason?: string;
  /** The intake: at creation for every status but draft unless given; null for a draft cancelled. */
  readonly acceptedAt?: number | null;
  readonly complaint?: string | null;
  readonly condition?: string | null;
  readonly diagnostics?: string | null;
  readonly result?: string | null;
  readonly recommendations?: string | null;
  readonly dueOn?: string | null;
  readonly responsibleId?: string;
  readonly performerIds?: readonly string[];
  /** Its lines, added before it is closed or cancelled. */
  readonly items?: readonly TestWorkOrderItem[];
  readonly createdAt?: number;
}

/** Adds LINE to the open work order WORK_ORDER_ID, with the amounts the server computes. */
function insertWorkOrderItem(
  db: Sqlite,
  workshopId: string,
  workOrderId: string,
  line: TestWorkOrderItem,
): string {
  const at = line.createdAt ?? TEST_NOW;
  const id = newId(at);
  const kind = line.kind ?? 'labor';
  const price = line.price === undefined ? 150_000 : line.price;
  const quantity = line.quantity ?? 1000;
  const discountBp = line.discountBp ?? 0;
  ormOf(db)
    .insert(schema.workOrderItems)
    .values({
      id,
      workshopId,
      workOrderId,
      kind,
      serviceId: line.serviceId ?? null,
      name: line.name ?? (kind === 'labor' ? 'Test labor' : 'Test part'),
      unit: line.unit ?? (kind === 'labor' ? 'service' : 'piece'),
      quantity,
      price,
      discountBp,
      amount: price === null ? null : lineAmounts({ price, quantity, discountBp }).amount,
      comment: line.comment ?? null,
      performerId: line.performerId ?? null,
      createdAt: at,
      updatedAt: at,
    })
    .run();
  return id;
}

/** The total of the work order WORK_ORDER_ID's priced lines (WO-010). */
function totalOf(db: Sqlite, workOrderId: string): number {
  const lines = db
    .prepare<[string], { price: number | null; quantity: number; discountBp: number }>(
      'SELECT price, quantity, discount_bp AS discountBp FROM work_order_items WHERE work_order_id = ?',
    )
    .all(workOrderId);
  return orderSums(lines).total;
}

/**
 * Adds a work order as the server would leave it, numbered from the workshop's counter, with its
 * lines and its total, its assignees, and a status history entry for the status it has, and
 * returns its ID. A closed or cancelled order gets its lines and assignees before it ends, since
 * the database freezes them then.
 */
export function addWorkOrder(db: Sqlite, workshopId: string, order: TestWorkOrder): string {
  const at = order.createdAt ?? TEST_NOW;
  const id = newId(at);
  const status = order.status ?? 'accepted';
  const acceptedAt =
    order.acceptedAt === undefined ? (status === 'draft' ? null : at) : order.acceptedAt;
  // Open until the end: closing and cancelling write the row in one UPDATE (decision 7).
  const openStatus =
    status === 'closed'
      ? 'ready'
      : status === 'cancelled'
        ? acceptedAt === null
          ? 'draft'
          : 'accepted'
        : status;
  return transaction(db, () => {
    const counter = db
      .prepare<[string, string], { lastNumber: number }>(
        `INSERT INTO document_counters (workshop_id, document_type, last_number) VALUES (?, ?, 1)
         ON CONFLICT (workshop_id, document_type) DO UPDATE SET last_number = last_number + 1
         RETURNING last_number AS lastNumber`,
      )
      .get(workshopId, WORK_ORDER_COUNTER);
    const workshop = db
      .prepare<[string], { currency: string }>('SELECT currency FROM workshops WHERE id = ?')
      .get(workshopId);
    if (counter === undefined || workshop === undefined) throw new Error('No such workshop');
    const orm = ormOf(db);
    orm
      .insert(schema.workOrders)
      .values({
        id,
        workshopId,
        number: counter.lastNumber,
        type: order.type ?? 'repair',
        status: openStatus,
        heldFrom: openStatus === 'on_hold' ? (order.heldFrom ?? 'accepted') : null,
        clientId: order.clientId,
        vehicleId: order.vehicleId,
        complaint: order.complaint ?? null,
        condition: order.condition ?? null,
        diagnostics: order.diagnostics ?? null,
        result: order.result ?? null,
        recommendations: order.recommendations ?? null,
        dueOn: order.dueOn ?? null,
        total: 0,
        currency: workshop.currency,
        acceptedAt: openStatus === 'draft' ? null : acceptedAt,
        createdBy: order.createdBy,
        createdAt: at,
        updatedAt: at,
      })
      .run();
    const assignees = [
      ...(order.responsibleId === undefined
        ? []
        : [{ userId: order.responsibleId, type: 'responsible' }]),
      ...[...new Set(order.performerIds ?? [])].map((userId) => ({ userId, type: 'performer' })),
    ];
    for (const { userId, type } of assignees) {
      orm
        .insert(schema.workOrderAssignments)
        .values({
          workshopId,
          workOrderId: id,
          userId,
          type,
          assignedBy: order.createdBy,
          assignedAt: at,
        })
        .run();
    }
    for (const line of order.items ?? []) insertWorkOrderItem(db, workshopId, id, line);
    const needsReason = status === 'on_hold' || status === 'cancelled';
    orm
      .insert(schema.workOrderStatusHistory)
      .values({
        id: newId(at),
        workshopId,
        workOrderId: id,
        oldStatus: null,
        newStatus: status,
        comment: needsReason ? (order.reason ?? 'Test reason') : null,
        authorId: order.createdBy,
        createdAt: at,
      })
      .run();
    db.prepare(
      `UPDATE work_orders SET total = ?, status = ?, closed_at = ?, cancelled_at = ? WHERE id = ?`,
    ).run(
      totalOf(db, id),
      status,
      status === 'closed' ? at : null,
      status === 'cancelled' ? at : null,
      id,
    );
    return id;
  });
}

/**
 * Adds a line to the open work order WORK_ORDER_ID, with the amounts the server computes, raises
 * the order's version and total, as a line change does, and returns the line's ID.
 */
export function addWorkOrderItem(
  db: Sqlite,
  workshopId: string,
  workOrderId: string,
  line: TestWorkOrderItem = {},
): string {
  return transaction(db, () => {
    const id = insertWorkOrderItem(db, workshopId, workOrderId, line);
    db.prepare(
      'UPDATE work_orders SET total = ?, version = version + 1, updated_at = ? WHERE id = ?',
    ).run(totalOf(db, workOrderId), line.createdAt ?? TEST_NOW, workOrderId);
    return id;
  });
}

/** scrypt is slow on purpose, so the test password is hashed once. */
let testPasswordHash: Promise<string> | undefined;

/** What a test user may set; the rest gets synthetic values. */
export interface TestUser {
  readonly login: string;
  /** How the lists name them: the login as typed unless given. */
  readonly displayName?: string;
  /** TEST_PASSWORD unless given. */
  readonly password?: string;
  readonly presets?: readonly Preset[];
  /**
   * The codes of a set the workshop made for this user alone, any string, as a newer release
   * might store: none unless given.
   */
  readonly permissions?: readonly string[];
  /** Other sets of the workshop the user holds, such as addPermissionSet adds. */
  readonly permissionSetIds?: readonly string[];
  readonly status?: UserStatus;
  /** Whether their password is a temporary one, as after a create or a reset: no unless given. */
  readonly mustChangePassword?: boolean;
  readonly createdAt?: number;
}

/**
 * Adds a user, normalized as the server stores them, who holds the given presets, a set the workshop made
 * with the given permissions, if any, and the other sets given. Returns their ID.
 */
export async function addUser(db: Sqlite, workshopId: string, user: TestUser): Promise<string> {
  const passwordHash =
    user.password === undefined
      ? await (testPasswordHash ??= hashPassword(TEST_PASSWORD))
      : await hashPassword(user.password);
  const at = user.createdAt ?? TEST_NOW;
  const id = newId(at);
  ormOf(db)
    .insert(schema.users)
    .values({
      id,
      workshopId,
      login: normalizeLogin(user.login),
      displayName: singleLine(user.displayName ?? user.login),
      passwordHash,
      status: user.status ?? 'active',
      mustChangePassword: user.mustChangePassword ?? false,
      createdAt: at,
      updatedAt: at,
    })
    .run();
  const sets = (user.presets ?? []).map((preset) => presetSet(db, workshopId, preset));
  if (user.permissions !== undefined) {
    sets.push(
      addPermissionSet(db, workshopId, {
        name: `Set of ${user.login}`,
        permissions: user.permissions,
        createdAt: at,
      }),
    );
  }
  sets.push(...(user.permissionSetIds ?? []));
  for (const permissionSetId of sets) {
    ormOf(db)
      .insert(schema.userPermissionSets)
      .values({ workshopId, userId: id, permissionSetId })
      .run();
  }
  return id;
}

/** What a test set the workshop made may set; the rest gets synthetic values. */
export interface TestPermissionSet {
  /** A name of its own unless given. */
  readonly name?: string;
  /**
   * Its codes, any string, as a newer release might store one this one doesn't know: scan.resolve
   * unless given.
   */
  readonly permissions?: readonly string[];
  readonly createdAt?: number;
}

/** How many sets the factory has named itself. */
let permissionSetsNamed = 0;

/**
 * Adds a permission set the workshop made (docs/modules/users.md, decision 1), with its codes, and
 * returns its ID. Without a name, it gets one of its own: no two sets of a workshop share one.
 */
export function addPermissionSet(
  db: Sqlite,
  workshopId: string,
  set: TestPermissionSet = {},
): string {
  const at = set.createdAt ?? TEST_NOW;
  const id = newId(at);
  if (set.name === undefined) permissionSetsNamed += 1;
  ormOf(db)
    .insert(schema.permissionSets)
    .values({
      id,
      workshopId,
      name: singleLine(set.name ?? `Test set ${permissionSetsNamed}`),
      createdAt: at,
      updatedAt: at,
    })
    .run();
  for (const permission of set.permissions ?? ['scan.resolve']) {
    ormOf(db)
      .insert(schema.permissionSetPermissions)
      .values({ workshopId, permissionSetId: id, permission })
      .run();
  }
  return id;
}

/**
 * The rows of the workshop's presets, one per preset, as the setup makes them (createDefaultSetup):
 * those it lacks are added. Returns the ID of each preset's set.
 */
export function addPresetSets(db: Sqlite, workshopId: string): Readonly<Record<Preset, string>> {
  const ids = PRESETS.map((preset) => [preset, presetSet(db, workshopId, preset)] as const);
  return Object.fromEntries(ids) as Record<Preset, string>;
}

/** The ID of the row of PRESET in the workshop's permission sets, added if it has none yet. */
function presetSet(db: Sqlite, workshopId: string, preset: Preset): string {
  const found = db
    .prepare<[string, string], { id: string }>(
      'SELECT id FROM permission_sets WHERE workshop_id = ? AND preset = ?',
    )
    .get(workshopId, preset)?.id;
  if (found !== undefined) return found;
  const id = newId(TEST_NOW);
  ormOf(db)
    .insert(schema.permissionSets)
    .values({ id, workshopId, preset, createdAt: TEST_NOW, updatedAt: TEST_NOW })
    .run();
  return id;
}

/**
 * Opens a session for a user on a device, as signing in would, and returns its token. It was last
 * used as it began, unless given, and is live unless it ended.
 */
export function openSession(
  db: Sqlite,
  session: {
    readonly workshopId: string;
    readonly userId: string;
    readonly deviceId: string;
    /** When the user signed in: TEST_NOW unless given. */
    readonly at?: number;
    readonly lastSeenAt?: number;
    /** When it was ended, as by signing out. */
    readonly endedAt?: number;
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
      lastSeenAt: session.lastSeenAt ?? at,
      expiresAt: at + settings.sessionMaxMs,
      endedAt: session.endedAt ?? null,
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

/** A test API for a new server, which waits for its owner to finish the setup. */
export interface FreshTestApi {
  readonly app: FastifyInstance;
  readonly routes: readonly RouteRecord[];
  readonly db: Sqlite;
  readonly clock: TestClock;
}

/**
 * A ready API instance for a new server, which set itself up at its first start as the server
 * does (architecture §6, First run): its database holds the workshop and the owner admin, whose
 * password is admin and must be changed. In SAFE_MODE it is a server that found its database
 * damaged, as its empty one, set up the same way, stands in for it.
 */
export async function buildFreshTestApi(
  options: {
    /** The backups; none unless given. */
    readonly backups?: () => BackupService | undefined;
    readonly safeMode?: boolean;
  } = {},
): Promise<FreshTestApi> {
  const db = migratedDatabase();
  const clock: TestClock = { now: TEST_NOW };
  await createDefaultSetup(db, TEST_NOW);
  const app = Fastify();
  const routes = await registerApi(app, {
    serverVersion: TEST_SERVER_VERSION,
    latestApp: TEST_APP,
    database: db,
    clock: () => clock.now,
    backups: options.backups,
    safeMode: options.safeMode,
  });
  app.addHook('onClose', () => db.close());
  await app.ready();
  return { app, routes, db, clock };
}

/**
 * Signs in as the owner a new server made, with the default password, in a browser that isn't
 * paired yet, which that pairs: the Cookie header its next requests carry.
 */
export async function signedInAsDefaultOwner(
  api: { readonly app: FastifyInstance },
  headers: Record<string, string> = {},
): Promise<string> {
  const response = await api.app.inject({
    method: 'POST',
    url: '/api/v1/auth/sign-in',
    headers,
    payload: DEFAULT_OWNER,
  });
  if (response.statusCode !== 200) {
    throw new Error(`Signing in as the default owner failed: ${response.statusCode}`);
  }
  return cookieHeaderOf(response);
}

/** The cookies RESPONSE sets, as the Cookie header a browser sends back. */
export function cookieHeaderOf(response: { readonly headers: Record<string, unknown> }): string {
  const headers = response.headers['set-cookie'];
  return (Array.isArray(headers) ? headers.map(String) : [])
    .map((header) => header.split(';')[0])
    .join('; ');
}

/** A user, as addUser adds them, signed in on a new device: the headers their requests carry. */
export async function signedInAs(
  api: TestApi,
  user: Omit<TestUser, 'permissions'> & { readonly permissions?: readonly PermissionCode[] },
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
