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
    /**
     * Free text that the printed documents carry under the workshop's name, such as its address,
     * phone and legal details (docs/modules/work-orders.md, decision 9); null when it has none.
     * Added later, so last.
     */
    printDetails: text('print_details'),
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

/**
 * Work orders (spec §9.4, docs/modules/work-orders.md). None is ever deleted: a draft no longer
 * wanted is cancelled, so numbers leave no gaps. Once an order is closed or cancelled, triggers
 * refuse any change to it, its lines, its assignments and its approvals (decision 7).
 */
export const workOrders = sqliteTable(
  'work_orders',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    /** The number people use, shown as No. 125 (decision 1), from document_counters (WO-001). */
    number: integer('number').notNull(),
    /** A code of WORK_ORDER_TYPES (packages/domain). No CHECK, so a release can add one. */
    type: text('type').notNull(),
    status: text('status').notNull(),
    /** The status an order on hold goes back to when it resumes; null unless on hold. */
    heldFrom: text('held_from'),
    /** The client it was made for, which stays when the vehicle changes hands (WO-002). */
    clientId: text('client_id').notNull(),
    vehicleId: text('vehicle_id').notNull(),
    /** The complaint, or the task (WO-005). */
    complaint: text('complaint'),
    /** The condition at intake: fixed once the order is accepted (decision 14). */
    condition: text('condition'),
    diagnostics: text('diagnostics'),
    result: text('result'),
    /** Recommendations and the next service (spec §3.2), such as work the client declined. */
    recommendations: text('recommendations'),
    /** The planned due date, YYYY-MM-DD (WO-004). */
    dueOn: text('due_on'),
    /**
     * The actual total (WO-010), in minor units of `currency`: the sum of the priced lines'
     * amounts, which the server keeps up to date, frozen at closing.
     */
    total: integer('total').notNull(),
    /** The workshop's currency when the order was made (architecture §9). */
    currency: text('currency').notNull(),
    /** The intake: when the order first became accepted. It stays when the order is cancelled. */
    acceptedAt: integer('accepted_at'),
    /** The closing, which is the handover. */
    closedAt: integer('closed_at'),
    cancelledAt: integer('cancelled_at'),
    createdBy: text('created_by').notNull(),
    /** Raised by every change to the order, its lines or its assignments. */
    version: integer('version').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    unique('work_orders_workshop_id').on(table.workshopId, table.id),
    unique('work_orders_number').on(table.workshopId, table.number),
    foreignKey({
      columns: [table.workshopId, table.clientId],
      foreignColumns: [clients.workshopId, clients.id],
    }),
    foreignKey({
      columns: [table.workshopId, table.vehicleId],
      foreignColumns: [vehicles.workshopId, vehicles.id],
    }),
    foreignKey({
      columns: [table.workshopId, table.createdBy],
      foreignColumns: [users.workshopId, users.id],
    }),
    check('work_orders_number', sql`number >= 1`),
    check(
      'work_orders_status',
      sql`status IN ('draft', 'accepted', 'diagnostics', 'awaiting_approval', 'awaiting_parts', 'in_progress', 'quality_check', 'ready', 'closed', 'on_hold', 'cancelled')`,
    ),
    // Each side is TRUE or FALSE, never NULL, which a CHECK would let through.
    check(
      'work_orders_held_from',
      sql`(status = 'on_hold' AND held_from IS NOT NULL AND held_from IN ('accepted', 'diagnostics', 'awaiting_approval', 'awaiting_parts', 'in_progress', 'quality_check', 'ready')) OR (status <> 'on_hold' AND held_from IS NULL)`,
    ),
    check('work_orders_due_on', sql`due_on GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'`),
    check('work_orders_total', sql`total >= 0`),
    check('work_orders_currency', sql`currency GLOB '[A-Z][A-Z][A-Z]'`),
    check(
      'work_orders_accepted_at',
      sql`status = 'cancelled' OR (status = 'draft') = (accepted_at IS NULL)`,
    ),
    check('work_orders_closed_at', sql`(status = 'closed') = (closed_at IS NOT NULL)`),
    check('work_orders_cancelled_at', sql`(status = 'cancelled') = (cancelled_at IS NOT NULL)`),
    index('work_orders_status').on(table.workshopId, table.status, table.number),
    index('work_orders_client').on(table.workshopId, table.clientId, table.number),
    index('work_orders_vehicle').on(table.workshopId, table.vehicleId, table.number),
  ],
);

/**
 * The lines of a work order (spec §9.5, WO-006): labor, from the price list or typed, and parts,
 * materials and consumables, which R1 keeps as free text with no effect on stock (decision 4). A
 * line copies the name, unit and price it was made with: a change to the price list never touches
 * it. Its amount is the server's (packages/domain, lineAmounts).
 */
export const workOrderItems = sqliteTable(
  'work_order_items',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    workOrderId: text('work_order_id').notNull(),
    /** labor or material. */
    kind: text('kind').notNull(),
    /** The service a labor line came from; null for a line typed by hand. */
    serviceId: text('service_id'),
    /** The service's name when the line was made, or the name typed. */
    name: text('name').notNull(),
    /** A code of ITEM_UNITS (packages/domain). No CHECK, so a release can add one. */
    unit: text('unit').notNull(),
    /** In thousandths: 1.5 h is 1500. */
    quantity: integer('quantity').notNull(),
    /** Minor units per unit; null while the line has no price (decision 3). */
    price: integer('price'),
    /** The discount in basis points: 7.5% is 750. */
    discountBp: integer('discount_bp').notNull().default(0),
    /** What the line adds to the total, in minor units; null while it has no price. */
    amount: integer('amount'),
    comment: text('comment'),
    /** Who did the work of a labor line: one of the order's assignees when it was set. */
    performerId: text('performer_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workshopId, table.workOrderId],
      foreignColumns: [workOrders.workshopId, workOrders.id],
    }),
    foreignKey({
      columns: [table.workshopId, table.serviceId],
      foreignColumns: [services.workshopId, services.id],
    }),
    foreignKey({
      columns: [table.workshopId, table.performerId],
      foreignColumns: [users.workshopId, users.id],
    }),
    check('work_order_items_kind', sql`kind IN ('labor', 'material')`),
    // Only labor comes from the price list, and only labor has a performer.
    check('work_order_items_service', sql`kind = 'labor' OR service_id IS NULL`),
    check('work_order_items_performer', sql`kind = 'labor' OR performer_id IS NULL`),
    check('work_order_items_name', sql`name <> ''`),
    check('work_order_items_quantity', sql`quantity BETWEEN 1 AND 1000000`),
    // The cap of a price, the price list's, on which the safe totals rest (WO-010).
    check('work_order_items_price', sql`price BETWEEN 0 AND 9999999999`),
    check('work_order_items_discount', sql`discount_bp BETWEEN 0 AND 10000`),
    // An amount exactly while there is a price, and never below 0.
    check(
      'work_order_items_amount',
      sql`(price IS NULL) = (amount IS NULL) AND ifnull(amount, 0) >= 0`,
    ),
    index('work_order_items_order').on(table.workshopId, table.workOrderId),
  ],
);

/**
 * Who works on an order (WO-007): its one responsible person, and its performers. Removing an
 * assignment deletes its row; the audit log keeps who made the change, and when.
 */
export const workOrderAssignments = sqliteTable(
  'work_order_assignments',
  {
    workshopId: text('workshop_id').notNull(),
    workOrderId: text('work_order_id').notNull(),
    userId: text('user_id').notNull(),
    /** responsible or performer. */
    type: text('type').notNull(),
    assignedBy: text('assigned_by').notNull(),
    assignedAt: integer('assigned_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workOrderId, table.userId, table.type] }),
    foreignKey({
      columns: [table.workshopId, table.workOrderId],
      foreignColumns: [workOrders.workshopId, workOrders.id],
    }),
    foreignKey({
      columns: [table.workshopId, table.userId],
      foreignColumns: [users.workshopId, users.id],
    }),
    foreignKey({
      columns: [table.workshopId, table.assignedBy],
      foreignColumns: [users.workshopId, users.id],
    }),
    check('work_order_assignments_type', sql`type IN ('responsible', 'performer')`),
    // One responsible person per order.
    uniqueIndex('work_order_assignments_responsible')
      .on(table.workOrderId)
      .where(sql`type = 'responsible'`),
    // A user's orders, for the list of their own (My orders in the app).
    index('work_order_assignments_user').on(table.workshopId, table.userId),
  ],
);

/**
 * Every status an order has had (WO-008), with who changed it and why. Append-only: triggers
 * refuse UPDATE and DELETE.
 */
export const workOrderStatusHistory = sqliteTable(
  'work_order_status_history',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    workOrderId: text('work_order_id').notNull(),
    /** Null for the status the order was created with. */
    oldStatus: text('old_status'),
    newStatus: text('new_status').notNull(),
    /** The reason, always given for on_hold and cancelled. */
    comment: text('comment'),
    authorId: text('author_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workshopId, table.workOrderId],
      foreignColumns: [workOrders.workshopId, workOrders.id],
    }),
    foreignKey({
      columns: [table.workshopId, table.authorId],
      foreignColumns: [users.workshopId, users.id],
    }),
    // Putting an order on hold and cancelling it need a reason (decision 8).
    check(
      'work_order_status_history_reason',
      sql`new_status NOT IN ('on_hold', 'cancelled') OR (comment IS NOT NULL AND comment <> '')`,
    ),
    index('work_order_status_history_order').on(
      table.workshopId,
      table.workOrderId,
      table.createdAt,
    ),
  ],
);

/**
 * The estimates the client decided on, one version each (WO-009): the total and the lines put to
 * them, approved or declined. Append-only: triggers refuse UPDATE and DELETE.
 */
export const workOrderApprovals = sqliteTable(
  'work_order_approvals',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    workOrderId: text('work_order_id').notNull(),
    /** 1, 2, … per order. Not `version`, which elsewhere names a row's concurrency version. */
    estimateVersion: integer('estimate_version').notNull(),
    /** The estimate: the order's total when the decision was recorded, in minor units. */
    amount: integer('amount').notNull(),
    /** The lines as they were, as JSON. */
    items: text('items').notNull(),
    /** approved or declined. */
    decision: text('decision').notNull(),
    /** A code of APPROVAL_METHODS (packages/domain). No CHECK, so a signature can join them. */
    method: text('method').notNull(),
    comment: text('comment'),
    recordedBy: text('recorded_by').notNull(),
    /** When the decision was recorded, by the server's clock. */
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workshopId, table.workOrderId],
      foreignColumns: [workOrders.workshopId, workOrders.id],
    }),
    foreignKey({
      columns: [table.workshopId, table.recordedBy],
      foreignColumns: [users.workshopId, users.id],
    }),
    unique('work_order_approvals_estimate_version').on(table.workOrderId, table.estimateVersion),
    check('work_order_approvals_estimate_version', sql`estimate_version >= 1`),
    check('work_order_approvals_amount', sql`amount >= 0`),
    check('work_order_approvals_decision', sql`decision IN ('approved', 'declined')`),
    check('work_order_approvals_items', sql`json_valid(items)`),
  ],
);

/**
 * Comments on an order, in any status: they annotate it, and never change it. Append-only:
 * triggers refuse UPDATE and DELETE.
 */
export const workOrderComments = sqliteTable(
  'work_order_comments',
  {
    id: text('id').primaryKey(),
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    workOrderId: text('work_order_id').notNull(),
    authorId: text('author_id').notNull(),
    text: text('text').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workshopId, table.workOrderId],
      foreignColumns: [workOrders.workshopId, workOrders.id],
    }),
    foreignKey({
      columns: [table.workshopId, table.authorId],
      foreignColumns: [users.workshopId, users.id],
    }),
    check('work_order_comments_text', sql`text <> ''`),
    index('work_order_comments_order').on(table.workshopId, table.workOrderId, table.createdAt),
  ],
);

/**
 * The counters of document numbers, one per workshop and type of document (architecture §9):
 * work_order, and later sales and storage contracts. A create takes the next number in its own
 * transaction, so a refused create takes none.
 */
export const documentCounters = sqliteTable(
  'document_counters',
  {
    workshopId: text('workshop_id')
      .notNull()
      .references(() => workshops.id),
    /** Such as work_order (packages/domain, WORK_ORDER_COUNTER). */
    documentType: text('document_type').notNull(),
    /** The number the last document took. */
    lastNumber: integer('last_number').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workshopId, table.documentType] }),
    check('document_counters_last_number', sql`last_number >= 0`),
  ],
);
