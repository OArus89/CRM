// The database schema in Drizzle's terms (architecture §9). drizzle-kit generates each migration
// from a change to this file: `pnpm --filter @motoservice/db exec drizzle-kit generate --name <name>`.
// Before the migration is committed, every CREATE TABLE in it gets STRICT, which Drizzle can't
// express and a test requires, and what Drizzle can't express at all, such as triggers, goes into a
// custom migration (`--custom`). Table and column names are the spec's (§10).
import { sql } from 'drizzle-orm';
import { check, index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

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
