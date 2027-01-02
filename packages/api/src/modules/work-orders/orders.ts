import { ormOf, recordAudit, schema, type Sqlite } from '@motoservice/db';
import { isCalendarDate, singleLine, type PermissionCode } from '@motoservice/domain';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { Caller } from '../../platform/auth/caller.ts';
import { refusals, type Outcome as OutcomeOf } from '../../platform/refusals.ts';

const { clients, vehicles, workOrders } = schema;

// What every use case of work orders shares (docs/modules/work-orders.md, Rules): how they refuse,
// which orders a caller sees, and the checks a change to an order makes, in their order.

/** Why a use case of work orders refused, which its route answers as an error. */
export type Refusal =
  | { readonly kind: 'not-found' }
  | { readonly kind: 'closed' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'forbidden'; readonly permission: PermissionCode }
  /** A field the schema let through, but that the stored order or the calendar refuses (400). */
  | { readonly kind: 'invalid'; readonly message: string }
  | { readonly kind: 'client-not-found' }
  | { readonly kind: 'client-archived' }
  | { readonly kind: 'vehicle-not-found' }
  | { readonly kind: 'vehicle-archived' }
  | { readonly kind: 'vehicle-not-of-client' }
  | { readonly kind: 'assignee-not-allowed' }
  | { readonly kind: 'reason-required' };

/** What a use case did, or why it refused. */
export type Outcome<T> = OutcomeOf<T, Refusal>;

const workOrderRefusals = refusals<Refusal>();

/** Refuses with REFUSAL, rolling back what the use case did (platform/refusals.ts). */
export const refuse: (refusal: Refusal) => never = workOrderRefusals.refuse;

/** What WORK returns, or the refusal it threw with `refuse`. */
export const outcomeOf: <T>(work: () => T) => Outcome<T> = workOrderRefusals.outcomeOf;

export type OrderRow = typeof workOrders.$inferSelect;

type Changes = Record<string, readonly [before: unknown, after: unknown]>;

/**
 * How a caller sees an order (decision 5): `full`, with its client; or `history`, a closed order of
 * a vehicle with an open order assigned to them, whose client may be a previous owner, so the
 * order shows no client and a search by the client leaves it out (decision 15).
 */
export type Scope = 'full' | 'history';

/** CALLER's scope (decision 5), as conditions over a query of `work_orders`. */
export interface ScopeConditions {
  /**
   * The orders CALLER sees with their clients: every one with work_orders.read_all, otherwise
   * those they are assigned to, as the responsible person or a performer, or created.
   */
  readonly full: SQL;
  /** The orders CALLER sees at all: those, and the history of the vehicles they work on. */
  readonly visible: SQL;
}

/**
 * CALLER's scope (decision 5): with work_orders.read_all, every order of their workshop; without
 * it, the orders they are assigned to or created, and, to read and comment on, the closed orders
 * of a vehicle with an open order assigned to them. The list, the card, the scan and every change
 * to an order go by these conditions, so that they agree on what a caller sees.
 */
export function scopeOf(caller: Caller): ScopeConditions {
  if (caller.permissions.has('work_orders.read_all')) return { full: sql`1`, visible: sql`1` };
  const me = caller.user.id;
  // Plain SQL over work_orders as the query names it: Drizzle leaves the table out of a column's
  // name in the select list of a query of one table, where the subqueries' tables would be read.
  const own = sql`(work_orders.created_by = ${me} OR EXISTS (
    SELECT 1 FROM work_order_assignments AS mine
    WHERE mine.workshop_id = work_orders.workshop_id
      AND mine.work_order_id = work_orders.id
      AND mine.user_id = ${me}
  ))`;
  const vehicleHistory = sql`(work_orders.status = 'closed' AND EXISTS (
    SELECT 1 FROM work_orders AS open_order
    JOIN work_order_assignments AS mine
      ON mine.workshop_id = open_order.workshop_id AND mine.work_order_id = open_order.id
    WHERE open_order.workshop_id = work_orders.workshop_id
      AND open_order.vehicle_id = work_orders.vehicle_id
      AND open_order.status NOT IN ('closed', 'cancelled')
      AND mine.user_id = ${me}
  ))`;
  return { full: own, visible: sql`(${own} OR ${vehicleHistory})` };
}

// The order of checks of a request that changes an order or comments on it (docs/modules/
// work-orders.md, Concurrency, retries and audit): 1. the schema and the route's codes, which
// Fastify checks; 2. an unknown order, or another workshop's (orderOf); 3. a stored
// Idempotency-Key's answer, for a posting (postOnce); 4. an order outside the scope (checkScope);
// 5. a closed or cancelled order (checkOpen); 6. the answers of a change that changes nothing,
// whatever the version; 7. the codes the use case checks; 8. the version (checkVersion); 9. the
// other refusals. A posting makes check 2 before postOnce, and the others in it.

/**
 * The order ORDER_ID of the workshop WORKSHOP_ID, in any status (check 2); refuses one the
 * workshop doesn't have as NOT_FOUND, as it does an order outside the caller's scope.
 */
export function orderOf(db: Sqlite, workshopId: string, orderId: string): OrderRow {
  return (
    ormOf(db)
      .select()
      .from(workOrders)
      .where(and(eq(workOrders.workshopId, workshopId), eq(workOrders.id, orderId)))
      .get() ?? refuse({ kind: 'not-found' })
  );
}

/** How CALLER sees the order ROW (check 4); refuses one outside their scope as NOT_FOUND. */
export function checkScope(db: Sqlite, caller: Caller, row: OrderRow): Scope {
  if (caller.permissions.has('work_orders.read_all')) return 'full';
  const scope = scopeOf(caller);
  const seen = ormOf(db)
    .select({ full: sql<number>`${scope.full}`, visible: sql<number>`${scope.visible}` })
    .from(workOrders)
    .where(and(eq(workOrders.workshopId, row.workshopId), eq(workOrders.id, row.id)))
    .get();
  if (seen === undefined || seen.visible !== 1) refuse({ kind: 'not-found' });
  return seen.full === 1 ? 'full' : 'history';
}

/** The order ORDER_ID that CALLER sees, and how (checks 2 and 4). */
export function visibleOrder(
  db: Sqlite,
  caller: Caller,
  orderId: string,
): { readonly row: OrderRow; readonly scope: Scope } {
  const row = orderOf(db, caller.workshopId, orderId);
  return { row, scope: checkScope(db, caller, row) };
}

/**
 * Refuses a change to the order ROW once it is closed or cancelled (check 5): nothing of it
 * changes again but its comments (decision 7). The database's triggers would refuse the write too,
 * but as a failure of the server.
 */
export function checkOpen(row: OrderRow): void {
  if (row.status === 'closed') refuse({ kind: 'closed' });
  if (row.status === 'cancelled') refuse({ kind: 'cancelled' });
}

/** Refuses a change sent with another VERSION of the order ROW than the one it has (check 8). */
export function checkVersion(row: OrderRow, version: number): void {
  if (row.version !== version) refuse({ kind: 'conflict' });
}

/**
 * Records ACTION on the order ORDER_ID, with CHANGES, in the transaction of the change: its author,
 * device and time (docs/modules/work-orders.md, Audit). Texts that can hold personal data are
 * recorded by name only, as [null, null].
 */
export function auditOrder(
  db: Sqlite,
  caller: Caller,
  entry: { readonly orderId: string; readonly action: string; readonly changes: Changes },
  now: number,
): void {
  recordAudit(db, {
    workshopId: caller.workshopId,
    at: now,
    actorId: caller.user.id,
    deviceId: caller.device.id,
    action: entry.action,
    entityType: 'work_order',
    entityId: entry.orderId,
    changes: entry.changes,
  });
}

/**
 * A text of an order as it keeps it, such as the complaint: as sent, which the schema trimmed, but
 * null for none, and for one with nothing to see in it.
 */
export function textOf(text: string | null | undefined): string | null {
  return text === undefined || text === null || singleLine(text) === '' ? null : text;
}

/**
 * Refuses a due date that isn't a day of the calendar (WO-004): the schema takes any YYYY-MM-DD,
 * and the database's CHECK on the pattern would take 2027-02-30 and refuse 2027-20-01 as it is
 * written. Refused before anything is read or kept, as the schema would.
 */
export function checkDueOn(dueOn: string | null | undefined): void {
  if (typeof dueOn === 'string' && !isCalendarDate(dueOn)) {
    refuse({ kind: 'invalid', message: 'dueOn is not a day of the calendar' });
  }
}

/**
 * The client–vehicle check (WO-003, spec §15 case 3), which create_work_order makes, and accepting
 * a draft makes again: the client and the vehicle must be active ones of the workshop WORKSHOP_ID,
 * and the vehicle the client's now. It holds as the order is made, not through a foreign key, so
 * that an order keeps its client when its vehicle changes hands (architecture §9). Returns the
 * vehicle, as readings at intake need it.
 */
export function checkClientAndVehicle(
  db: Sqlite,
  workshopId: string,
  { clientId, vehicleId }: { readonly clientId: string; readonly vehicleId: string },
): { readonly mileageUnit: string } {
  const orm = ormOf(db);
  const client = orm
    .select({ archivedAt: clients.archivedAt })
    .from(clients)
    .where(and(eq(clients.workshopId, workshopId), eq(clients.id, clientId)))
    .get();
  if (client === undefined) refuse({ kind: 'client-not-found' });
  if (client.archivedAt !== null) refuse({ kind: 'client-archived' });
  const vehicle = orm
    .select({
      clientId: vehicles.clientId,
      archivedAt: vehicles.archivedAt,
      mileageUnit: vehicles.mileageUnit,
    })
    .from(vehicles)
    .where(and(eq(vehicles.workshopId, workshopId), eq(vehicles.id, vehicleId)))
    .get();
  if (vehicle === undefined) refuse({ kind: 'vehicle-not-found' });
  if (vehicle.archivedAt !== null) refuse({ kind: 'vehicle-archived' });
  if (vehicle.clientId !== clientId) refuse({ kind: 'vehicle-not-of-client' });
  return { mileageUnit: vehicle.mileageUnit };
}
