// The database schema in Drizzle's terms (architecture §9). drizzle-kit generates each migration
// from a change to this file: `pnpm --filter @motoservice/db exec drizzle-kit generate --name <name>`.
// Before the migration is committed, every CREATE TABLE in it gets STRICT, which Drizzle can't
// express and a test requires, and what Drizzle can't express at all, such as triggers, goes into a
// custom migration (`--custom`). Table and column names are the spec's (§10).
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

/** The workshop the install serves (spec §10, `workshops`). Every business table refers to it. */
export const workshops = sqliteTable(
  'workshops',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    /** An IANA time zone, such as Europe/Moscow: instants are shown in it (architecture §9). */
    timezone: text('timezone').notNull(),
    /** An ISO 4217 code, such as RUB: the currency of its documents. */
    currency: text('currency').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  // Unqualified: a table drizzle-kit rebuilds has another name while it copies the rows.
  () => [check('workshops_currency', sql`currency GLOB '[A-Z][A-Z][A-Z]'`)],
);

/**
 * The postings already made, by Idempotency-Key (CLAUDE.md, Server operations): a retry gets the
 * stored result, and nothing is posted twice. See `postOnce`.
 */
export const operations = sqliteTable(
  'operations',
  {
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    /** The Idempotency-Key the client sent. */
    key: text('key').notNull(),
    /**
     * The paired device that sent the key, if one did: a key is that device's own, and another
     * device sending it is refused. No foreign key, as in audit_log.
     */
    deviceId: text('device_id'),
    /** The use case, such as post_sale: a key is never used for another. */
    operation: text('operation').notNull(),
    /** The SHA-256 of the request: a key is never used for another request. */
    requestHash: text('request_hash').notNull(),
    /** What the first request got, as JSON. */
    result: text('result').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.workshopId, table.key] })],
);

/**
 * Who changed what, and when (CLAUDE.md, Audit). It is append-only: triggers refuse UPDATE and
 * DELETE. An entry is written in the same transaction as the change, and never copies full
 * personal data. The users, devices and entities it names have no foreign keys, so that adding
 * their tables never rebuilds it. See `recordAudit`.
 */
export const auditLog = sqliteTable(
  'audit_log',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    at: integer('at').notNull(),
    /** The user who made the change; none for the server's own work, such as a scheduled job. */
    actorId: text('actor_id'),
    /** The paired device the request came from, if it came from one. */
    deviceId: text('device_id'),
    /** What happened, such as work_order.status_changed. */
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    /** The fields changed, as JSON: { "field": [before, after] }. */
    changes: text('changes'),
  },
  (table) => [
    index('audit_log_entity').on(table.workshopId, table.entityType, table.entityId, table.at),
    index('audit_log_at').on(table.workshopId, table.at),
  ],
);

/**
 * The people who sign in (spec §2, §9.1). A user is never deleted: deactivating one blocks their
 * sign-in and keeps every row that names them (AUTH-003).
 */
export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    /** How the user signs in, as the server normalizes it: unique in the workshop, whatever its case. */
    login: text('login').notNull(),
    displayName: text('display_name').notNull(),
    /** scrypt, with its parameters and salt (packages/api, secrets.ts); never the password. */
    passwordHash: text('password_hash').notNull(),
    status: text('status').notNull().default('active'),
    version: integer('version').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    /**
     * The owner's one-time recovery code, which servers before #93 gave at setup (architecture
     * §10), hashed like a password; none for anyone else, and no server makes one any more. Last,
     * as a column added later.
     */
    recoveryCodeHash: text('recovery_code_hash'),
    /**
     * Whether the user must choose a new password before anything else: the owner a new server
     * makes with the default password (architecture §6, First run). Added later, so last.
     */
    mustChangePassword: integer('must_change_password', { mode: 'boolean' })
      .notNull()
      .default(false),
  },
  (table) => [
    // What composite foreign keys refer to, so that nothing names another workshop's user.
    unique('users_workshop_id').on(table.workshopId, table.id),
    unique('users_login').on(table.workshopId, table.login),
    check('users_status', sql`status IN ('active', 'deactivated')`),
  ],
);

/**
 * Named sets of permissions that users hold, one or more each (spec §2). A preset's permissions
 * come from the code, so that a release can extend them; a set the workshop made lists its own in
 * permission_set_permissions.
 */
export const permissionSets = sqliteTable(
  'permission_sets',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    /** The preset this set is, such as owner; none for a set the workshop made. */
    preset: text('preset'),
    /** The name of a set the workshop made; a preset's name is in the string catalog. */
    name: text('name'),
    version: integer('version').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    unique('permission_sets_workshop_id').on(table.workshopId, table.id),
    unique('permission_sets_preset').on(table.workshopId, table.preset),
    unique('permission_sets_name').on(table.workshopId, table.name),
    check('permission_sets_preset_or_name', sql`(preset IS NULL) <> (name IS NULL)`),
  ],
);

/** The permissions of a set the workshop made: codes of the permission catalog. */
export const permissionSetPermissions = sqliteTable(
  'permission_set_permissions',
  {
    workshopId: text('workshop_id').notNull(),
    permissionSetId: text('permission_set_id').notNull(),
    permission: text('permission').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.permissionSetId, table.permission] }),
    foreignKey({
      columns: [table.workshopId, table.permissionSetId],
      foreignColumns: [permissionSets.workshopId, permissionSets.id],
    }),
  ],
);

/** Which permission sets each user holds. */
export const userPermissionSets = sqliteTable(
  'user_permission_sets',
  {
    workshopId: text('workshop_id').notNull(),
    userId: text('user_id').notNull(),
    permissionSetId: text('permission_set_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.permissionSetId] }),
    foreignKey({
      columns: [table.workshopId, table.userId],
      foreignColumns: [users.workshopId, users.id],
    }),
    foreignKey({
      columns: [table.workshopId, table.permissionSetId],
      foreignColumns: [permissionSets.workshopId, permissionSets.id],
    }),
    index('user_permission_sets_set').on(table.permissionSetId),
  ],
);

/**
 * The PCs and phones paired with the server (architecture §7.3–7.5). Only a paired device reaches
 * the API, and a revoked one never again. A device is never deleted, so that its sessions and the
 * audit log keep naming it.
 */
export const devices = sqliteTable(
  'devices',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    /** The SHA-256 of the device's credential, which only the device holds. */
    credentialHash: text('credential_hash').notNull(),
    /**
     * When its credential last reached the server, to the minute or so; empty until it first does.
     * Until a device's does, a server's setup is not done (architecture §6, First run).
     */
    lastSeenAt: integer('last_seen_at'),
    revokedAt: integer('revoked_at'),
    version: integer('version').notNull().default(1),
    /** When it was paired. */
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    unique('devices_workshop_id').on(table.workshopId, table.id),
    unique('devices_credential_hash').on(table.credentialHash),
    check('devices_kind', sql`kind IN ('pc', 'phone')`),
  ],
);

/**
 * Sessions: a user signed in on a paired device (architecture §10). One ends when the user signs
 * out, after a time unused, at its absolute limit, or when its device is revoked or its user
 * deactivated.
 */
export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id').notNull(),
    userId: text('user_id').notNull(),
    deviceId: text('device_id').notNull(),
    /** The SHA-256 of the session token, which only the device holds. */
    tokenHash: text('token_hash').notNull(),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
    /** When it ends at the latest, used or not. */
    expiresAt: integer('expires_at').notNull(),
    /** When it was ended: by signing out, or by the owner. */
    endedAt: integer('ended_at'),
  },
  (table) => [
    unique('sessions_token_hash').on(table.tokenHash),
    foreignKey({
      columns: [table.workshopId, table.userId],
      foreignColumns: [users.workshopId, users.id],
    }),
    foreignKey({
      columns: [table.workshopId, table.deviceId],
      foreignColumns: [devices.workshopId, devices.id],
    }),
    index('sessions_user').on(table.userId),
    index('sessions_device').on(table.deviceId),
  ],
);

/**
 * One-time codes that pair a new PC or phone (architecture §7.3, §7.4). Only a code's hash is
 * kept. A code works once, for a device of its kind, until it expires; a newer one from the same
 * user for the same kind, or revoking the device it was asked from, makes it expire at once.
 * Codes are never deleted, so that the device a code paired keeps its history.
 */
export const pairingCodes = sqliteTable(
  'pairing_codes',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    kind: text('kind').notNull(),
    /** The SHA-256 of the code without its hyphen, in capitals. */
    codeHash: text('code_hash').notNull(),
    /** The user who asked for it. */
    createdBy: text('created_by').notNull(),
    /** The device they asked from: revoking it ends its unused codes. */
    issuingDeviceId: text('issuing_device_id').notNull(),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    /** When it paired a device, which is then `device_id`. */
    usedAt: integer('used_at'),
    deviceId: text('device_id'),
  },
  (table) => [
    check('pairing_codes_kind', sql`kind IN ('pc', 'phone')`),
    foreignKey({
      columns: [table.workshopId, table.createdBy],
      foreignColumns: [users.workshopId, users.id],
    }),
    foreignKey({
      columns: [table.workshopId, table.issuingDeviceId],
      foreignColumns: [devices.workshopId, devices.id],
    }),
    foreignKey({
      columns: [table.workshopId, table.deviceId],
      foreignColumns: [devices.workshopId, devices.id],
    }),
    index('pairing_codes_code_hash').on(table.codeHash),
    index('pairing_codes_created_by').on(table.createdBy),
    index('pairing_codes_issuing_device').on(table.issuingDeviceId),
  ],
);

/**
 * The workshop's clients, people and organizations (spec §9.2, docs/modules/clients.md). R1 never
 * deletes one: archiving hides it, and keeps every document that names it.
 */
export const clients = sqliteTable(
  'clients',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    type: text('type').notNull(),
    /** A person's full name or an organization's name, trimmed. */
    name: text('name').notNull(),
    /** The name for search, duplicates and order, as `nameKey` (packages/domain) folds it. */
    nameKey: text('name_key').notNull(),
    /** The main phone, as typed. */
    phone: text('phone'),
    /** The phone's digits, as `phoneKey` writes them; null when it has none. */
    phoneKey: text('phone_key'),
    /** Other phones, messengers or a contact person, as free text. */
    contacts: text('contacts'),
    email: text('email'),
    address: text('address'),
    notes: text('notes'),
    /** When it was archived; null while it is active. */
    archivedAt: integer('archived_at'),
    version: integer('version').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    unique('clients_workshop_id').on(table.workshopId, table.id),
    check('clients_type', sql`type IN ('individual', 'organization')`),
    check('clients_name', sql`name <> ''`),
    index('clients_name_key').on(table.workshopId, table.nameKey, table.id),
    index('clients_phone_key').on(table.workshopId, table.phoneKey),
  ],
);

/**
 * The clients' own vehicles (spec §9.3, docs/modules/vehicles.md); the workshop's vehicles for
 * sale are another table, in R3. R1 never deletes one: archiving hides it. Which fields a vehicle
 * needs is the use case's rule, since spec §19 Q15 is open: every descriptive column allows null.
 */
export const vehicles = sqliteTable(
  'vehicles',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    /** The current client. A work order keeps the client it was made for. */
    clientId: text('client_id').notNull(),
    /** A code of VEHICLE_CATEGORIES (packages/domain). No CHECK, so a release can add one. */
    category: text('category').notNull(),
    make: text('make'),
    model: text('model'),
    /** The make and model for search and order, as `titleKey` folds them. */
    titleKey: text('title_key').notNull(),
    year: integer('year'),
    /** The VIN or frame number as typed, in capitals. */
    vin: text('vin'),
    /** The VIN for search, duplicates and scanning, as `vinKey` writes it. */
    vinKey: text('vin_key'),
    /** The registration number as typed, in capitals. */
    registration: text('registration'),
    /** The registration number for search, as `registrationKey` writes it. */
    registrationKey: text('registration_key'),
    /** Engine displacement, in cm³. */
    engineCc: integer('engine_cc'),
    color: text('color'),
    /** The unit of the vehicle's odometer, which new mileage readings take. */
    mileageUnit: text('mileage_unit').notNull().default('km'),
    notes: text('notes'),
    /** When it was archived; null while it is active. */
    archivedAt: integer('archived_at'),
    version: integer('version').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    unique('vehicles_workshop_id').on(table.workshopId, table.id),
    foreignKey({
      columns: [table.workshopId, table.clientId],
      foreignColumns: [clients.workshopId, clients.id],
    }),
    check('vehicles_mileage_unit', sql`mileage_unit IN ('km', 'mi')`),
    index('vehicles_client').on(table.workshopId, table.clientId),
    index('vehicles_title_key').on(table.workshopId, table.titleKey, table.id),
    index('vehicles_vin_key').on(table.workshopId, table.vinKey),
    index('vehicles_registration_key').on(table.workshopId, table.registrationKey),
  ],
);

/**
 * Mileage and engine-hours readings (spec §6, §9.3): separate histories, each in the order
 * (taken_on, created_at, id). Append-only: triggers refuse UPDATE and DELETE, so a wrong reading
 * is followed by a correct one. `source_id` has no foreign key, as in audit_log, so that adding a
 * source never rebuilds the table, which would drop its triggers.
 */
export const vehicleReadings = sqliteTable(
  'vehicle_readings',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    vehicleId: text('vehicle_id').notNull(),
    /** mileage or engine_hours. */
    type: text('type').notNull(),
    /** Mileage in whole units of `unit`; engine hours in tenths of an hour. */
    value: integer('value').notNull(),
    /** km or mi for mileage, as the vehicle's odometer was at entry; h for engine hours. */
    unit: text('unit').notNull(),
    /** The date of the reading, YYYY-MM-DD, in the workshop's time zone. */
    takenOn: text('taken_on').notNull(),
    /** Where it came from: manual in R1; work orders and storage contracts add their own. */
    sourceType: text('source_type').notNull(),
    /** The document it came from, once there are such sources. */
    sourceId: text('source_id'),
    /** Why it breaks the order of its history; required then. */
    reason: text('reason'),
    /** The user who entered it. */
    authorId: text('author_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workshopId, table.vehicleId],
      foreignColumns: [vehicles.workshopId, vehicles.id],
    }),
    foreignKey({
      columns: [table.workshopId, table.authorId],
      foreignColumns: [users.workshopId, users.id],
    }),
    check(
      'vehicle_readings_unit',
      sql`(type = 'mileage' AND unit IN ('km', 'mi')) OR (type = 'engine_hours' AND unit = 'h')`,
    ),
    check('vehicle_readings_value', sql`value >= 0`),
    check(
      'vehicle_readings_taken_on',
      sql`taken_on GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'`,
    ),
    index('vehicle_readings_history').on(
      table.workshopId,
      table.vehicleId,
      table.type,
      table.takenOn,
      table.createdAt,
    ),
  ],
);

/**
 * The workshop's price list (spec §9.5, docs/modules/services.md): the services that a work
 * order's labor lines are made from. A line copies the name, price and unit it was made with, so a
 * change here never touches one. Nothing is deleted: archiving takes a service out of use.
 */
export const services = sqliteTable(
  'services',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    /** The name, on one line, as `singleLine` (packages/domain) keeps it. */
    name: text('name').notNull(),
    /** The name for search, uniqueness and order, as `nameKey` folds a client's name. */
    nameKey: text('name_key').notNull(),
    /** Free text on one line, such as a kind of work; null when the service has none. */
    category: text('category'),
    /**
     * The category folded as the name is, and '' when there is none, so that uniqueness and the
     * filter need no NULL handling. All the services with one key share one spelling.
     */
    categoryKey: text('category_key').notNull().default(''),
    description: text('description'),
    /** The base price in minor units of the workshop's currency, which a work order line copies. */
    price: integer('price').notNull(),
    /** A code of SERVICE_UNITS (packages/domain). No CHECK, so a release can add one. */
    unit: text('unit').notNull(),
    /** When it was archived; null while it is active. */
    archivedAt: integer('archived_at'),
    version: integer('version').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    // What composite foreign keys refer to, such as those of work order lines.
    unique('services_workshop_id').on(table.workshopId, table.id),
    check('services_name', sql`name <> ''`),
    check('services_price', sql`price >= 0`),
    // A category and its key come and go together; a category is never ''.
    check('services_category', sql`(category IS NULL) = (category_key = '')`),
    index('services_name_key').on(table.workshopId, table.nameKey, table.id),
    // Two active services never share a name in a category; an archived one never clashes.
    uniqueIndex('services_active_name')
      .on(table.workshopId, table.categoryKey, table.nameKey)
      .where(sql`archived_at IS NULL`),
  ],
);
