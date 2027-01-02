import {
  workOrderApprovalItem,
  type WorkOrder,
  type WorkOrderAssignee,
  type WorkOrderDecision,
  type WorkOrderItem,
  type WorkOrderListItem,
  type WorkOrderStatusChange,
} from '@motoservice/contracts';
import { ormOf, schema, type Sqlite } from '@motoservice/db';
import {
  addMoney,
  ENGINE_HOURS_UNIT,
  isOverdue,
  lineAmounts,
  money,
  nameKey,
  nextStatuses,
  subtractMoney,
  ZERO_MONEY,
  type Money,
} from '@motoservice/domain';
import { and, asc, desc, eq, getTableColumns, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { z } from 'zod';
import type { Caller } from '../../platform/auth/caller.ts';
import { readingsOfOrder } from '../vehicles/readings.ts';
import {
  newestReadings,
  readingOf,
  vehicleTitle,
  workshopToday,
  type ReadingRow,
} from '../vehicles/vehicles.ts';
import { refuse, scopeOf, type OrderRow, type Scope, type ScopeConditions } from './orders.ts';

const {
  clients,
  users,
  vehicles,
  workOrderApprovals,
  workOrderAssignments,
  workOrderItems,
  workOrderStatusHistory,
  workOrders,
} = schema;

// The card of a work order and the rows of its list (docs/modules/work-orders.md, API), as a
// caller sees them: within their scope, and without the client of an order they see only as the
// history of a vehicle they work on (decision 15).

const creator = alias(users, 'creator');
const responsibleAssignment = alias(workOrderAssignments, 'responsible_assignment');
const responsibleUser = alias(users, 'responsible_user');

/**
 * An order as its card and its row in the list read it: with its client, its vehicle, its author
 * and its responsible person, and whether the caller sees it in full, with its client (1), or only
 * as the history of a vehicle they work on (0; decision 15).
 */
export interface SelectedOrder {
  readonly order: OrderRow;
  readonly client: {
    readonly name: string;
    readonly phone: string | null;
    readonly archivedAt: number | null;
  };
  readonly vehicle: {
    readonly make: string | null;
    readonly model: string | null;
    readonly year: number | null;
    readonly vin: string | null;
    readonly registration: string | null;
    readonly mileageUnit: string;
    readonly archivedAt: number | null;
  };
  readonly createdByName: string;
  readonly responsibleId: string | null;
  readonly responsibleName: string | null;
  readonly responsibleStatus: string | null;
  readonly full: number;
}

/**
 * The orders of CALLER's workshop that WHERE picks and SCOPE lets them see, as SelectedOrder reads
 * them.
 */
function selectOrders(
  db: Sqlite,
  caller: Caller,
  where: SQL | undefined,
  scope: ScopeConditions = scopeOf(caller),
) {
  return ormOf(db)
    .select({
      order: workOrders,
      client: { name: clients.name, phone: clients.phone, archivedAt: clients.archivedAt },
      vehicle: {
        make: vehicles.make,
        model: vehicles.model,
        year: vehicles.year,
        vin: vehicles.vin,
        registration: vehicles.registration,
        mileageUnit: vehicles.mileageUnit,
        archivedAt: vehicles.archivedAt,
      },
      createdByName: creator.displayName,
      responsibleId: responsibleUser.id,
      responsibleName: responsibleUser.displayName,
      responsibleStatus: responsibleUser.status,
      full: sql<number>`${scope.full}`,
    })
    .from(workOrders)
    .innerJoin(
      clients,
      and(eq(clients.workshopId, workOrders.workshopId), eq(clients.id, workOrders.clientId)),
    )
    .innerJoin(
      vehicles,
      and(eq(vehicles.workshopId, workOrders.workshopId), eq(vehicles.id, workOrders.vehicleId)),
    )
    .innerJoin(
      creator,
      and(eq(creator.workshopId, workOrders.workshopId), eq(creator.id, workOrders.createdBy)),
    )
    .leftJoin(
      responsibleAssignment,
      and(
        eq(responsibleAssignment.workshopId, workOrders.workshopId),
        eq(responsibleAssignment.workOrderId, workOrders.id),
        eq(responsibleAssignment.type, 'responsible'),
      ),
    )
    .leftJoin(
      responsibleUser,
      and(
        eq(responsibleUser.workshopId, responsibleAssignment.workshopId),
        eq(responsibleUser.id, responsibleAssignment.userId),
      ),
    )
    .where(and(eq(workOrders.workshopId, caller.workshopId), scope.visible, where))
    .$dynamic();
}

/** The order WHERE picks, if CALLER sees it. */
export function findOrder(db: Sqlite, caller: Caller, where: SQL): SelectedOrder | undefined {
  return selectOrders(db, caller, where).get();
}

/** The first LIMIT of the orders CALLER sees that WHERE picks, newest first by number. */
export function findOrders(
  db: Sqlite,
  caller: Caller,
  where: SQL | undefined,
  limit: number,
): SelectedOrder[] {
  return selectOrders(db, caller, where).orderBy(desc(workOrders.number)).limit(limit).all();
}

/** The assignee USER as a card shows them: a deactivated one stays, marked (WO-007). */
function assigneeOf(user: {
  readonly id: string;
  readonly name: string;
  readonly status: string;
}): WorkOrderAssignee {
  return { id: user.id, name: user.name, active: user.status === 'active' };
}

/** The responsible person of ORDER, as selectOrders found them; null until one is assigned. */
function responsibleOf(order: SelectedOrder): WorkOrderAssignee | null {
  const { responsibleId, responsibleName, responsibleStatus } = order;
  if (responsibleId === null || responsibleName === null || responsibleStatus === null) return null;
  return assigneeOf({ id: responsibleId, name: responsibleName, status: responsibleStatus });
}

/** A status change, as the card and the status history give it, with its author's name. */
export function statusChangeOf(
  row: typeof workOrderStatusHistory.$inferSelect & { readonly authorName: string },
): WorkOrderStatusChange {
  return {
    id: row.id,
    oldStatus: row.oldStatus,
    newStatus: row.newStatus,
    comment: row.comment,
    authorId: row.authorId,
    authorName: row.authorName,
    createdAt: row.createdAt,
  };
}

/** The newest status change of the order ORDER_ID: an order has one from its creation on. */
function lastStatusChange(db: Sqlite, workshopId: string, orderId: string): WorkOrderStatusChange {
  const row = ormOf(db)
    .select({ ...getTableColumns(workOrderStatusHistory), authorName: users.displayName })
    .from(workOrderStatusHistory)
    .innerJoin(
      users,
      and(
        eq(users.workshopId, workOrderStatusHistory.workshopId),
        eq(users.id, workOrderStatusHistory.authorId),
      ),
    )
    .where(
      and(
        eq(workOrderStatusHistory.workshopId, workshopId),
        eq(workOrderStatusHistory.workOrderId, orderId),
      ),
    )
    .orderBy(desc(workOrderStatusHistory.createdAt), desc(workOrderStatusHistory.id))
    .limit(1)
    .get();
  if (row === undefined) throw new Error(`Work order ${orderId} has no status history`);
  return statusChangeOf(row);
}

/** A decision on an estimate, as the card and the list of versions give it. */
export function decisionOf(
  row: typeof workOrderApprovals.$inferSelect & { readonly recordedByName: string },
): WorkOrderDecision {
  return {
    id: row.id,
    estimateVersion: row.estimateVersion,
    decision: row.decision,
    method: row.method,
    amount: row.amount,
    comment: row.comment,
    recordedById: row.recordedBy,
    recordedByName: row.recordedByName,
    createdAt: row.createdAt,
  };
}

/**
 * DECISION as a caller sees it: on an order they see only as a vehicle's history, without its
 * comment, which can name the previous owner or give their phone, as the order's client is hidden
 * from them (decision 15).
 */
function seenDecision(decision: WorkOrderDecision | null, full: boolean): WorkOrderDecision | null {
  return decision === null || full ? decision : { ...decision, comment: null };
}

/**
 * A version's lines, as `work_order_approvals.items` keeps them: as the approvals route gives them
 * (WorkOrderApprovalItem), of which the card needs each line's id and its amount then.
 */
const approvedLines = z.array(workOrderApprovalItem);

/** The estimate decisions of an order, as its card shows them (WO-009). */
interface Decisions {
  /** The newest decision, approved or declined; null before any. */
  readonly last: WorkOrderDecision | null;
  /** The newest approved estimate; null when none was approved. */
  readonly approved: WorkOrderDecision | null;
  /** The amount of each line of the newest approved estimate, by the line's id. */
  readonly approvedAmounts: ReadonlyMap<string, number> | null;
}

function decisionsOf(db: Sqlite, workshopId: string, orderId: string): Decisions {
  const newest = (where: SQL | undefined) =>
    ormOf(db)
      .select({ ...getTableColumns(workOrderApprovals), recordedByName: users.displayName })
      .from(workOrderApprovals)
      .innerJoin(
        users,
        and(
          eq(users.workshopId, workOrderApprovals.workshopId),
          eq(users.id, workOrderApprovals.recordedBy),
        ),
      )
      .where(
        and(
          eq(workOrderApprovals.workshopId, workshopId),
          eq(workOrderApprovals.workOrderId, orderId),
          where,
        ),
      )
      .orderBy(desc(workOrderApprovals.estimateVersion))
      .limit(1)
      .get();
  const last = newest(undefined);
  const approved =
    last === undefined || last.decision === 'approved'
      ? last
      : newest(eq(workOrderApprovals.decision, 'approved'));
  return {
    last: last === undefined ? null : decisionOf(last),
    approved: approved === undefined ? null : decisionOf(approved),
    approvedAmounts:
      approved === undefined
        ? null
        : new Map(
            approvedLines
              .parse(JSON.parse(approved.items))
              .map((line) => [line.id, line.amount] as const),
          ),
  };
}

/** The lines of an order, as its card shows them, and their sums. */
interface Lines {
  readonly items: WorkOrderItem[];
  readonly undiscountedTotal: Money;
  readonly discountTotal: Money;
  readonly unpricedCount: number;
}

/**
 * The lines of the order ORDER_ID in the order they were added, labor first (WO-006), each with its
 * amounts and whether the newest approved estimate holds it at its amount. A line's amount is the
 * one the server stored as it computed it; its undiscounted amount is price × quantity, rounded
 * once, and its discount the difference (packages/domain, lineAmounts). The sums are those of the
 * priced lines; a line without a price counts in none.
 */
function linesOf(
  db: Sqlite,
  workshopId: string,
  orderId: string,
  approvedAmounts: ReadonlyMap<string, number> | null,
): Lines {
  const rows = ormOf(db)
    .select({ item: workOrderItems, performerName: users.displayName })
    .from(workOrderItems)
    .leftJoin(
      users,
      and(
        eq(users.workshopId, workOrderItems.workshopId),
        eq(users.id, workOrderItems.performerId),
      ),
    )
    .where(and(eq(workOrderItems.workshopId, workshopId), eq(workOrderItems.workOrderId, orderId)))
    .orderBy(
      sql`CASE ${workOrderItems.kind} WHEN 'labor' THEN 0 ELSE 1 END`,
      asc(workOrderItems.createdAt),
      asc(workOrderItems.id),
    )
    .all();
  let undiscountedTotal = ZERO_MONEY;
  let discountTotal = ZERO_MONEY;
  let unpricedCount = 0;
  const items = rows.map(({ item, performerName }): WorkOrderItem => {
    let undiscounted: Money | null = null;
    let discount: Money | null = null;
    if (item.price === null || item.amount === null) {
      unpricedCount += 1;
    } else {
      undiscounted = lineAmounts({ ...item, price: item.price }).undiscounted;
      discount = subtractMoney(undiscounted, money(item.amount));
      undiscountedTotal = addMoney(undiscountedTotal, undiscounted);
      discountTotal = addMoney(discountTotal, discount);
    }
    return {
      id: item.id,
      kind: item.kind,
      serviceId: item.serviceId,
      name: item.name,
      unit: item.unit,
      quantity: item.quantity,
      price: item.price,
      discountBp: item.discountBp,
      undiscountedAmount: undiscounted,
      discountAmount: discount,
      amount: item.amount,
      comment: item.comment,
      performerId: item.performerId,
      performerName,
      approved:
        approvedAmounts === null
          ? null
          : item.amount !== null && approvedAmounts.get(item.id) === item.amount,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  });
  return { items, undiscountedTotal, discountTotal, unpricedCount };
}

/** The performers of the order ORDER_ID, in name order. */
function performersOf(db: Sqlite, workshopId: string, orderId: string): WorkOrderAssignee[] {
  return ormOf(db)
    .select({ id: users.id, name: users.displayName, status: users.status })
    .from(workOrderAssignments)
    .innerJoin(
      users,
      and(
        eq(users.workshopId, workOrderAssignments.workshopId),
        eq(users.id, workOrderAssignments.userId),
      ),
    )
    .where(
      and(
        eq(workOrderAssignments.workshopId, workshopId),
        eq(workOrderAssignments.workOrderId, orderId),
        eq(workOrderAssignments.type, 'performer'),
      ),
    )
    .all()
    .map((row) => ({ order: `${nameKey(row.name)}\u0000${row.id}`, assignee: assigneeOf(row) }))
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
    .map(({ assignee }) => assignee);
}

/**
 * The card of the order ORDER_ID as CALLER sees it at NOW (docs/modules/work-orders.md, API): in
 * any status, with its client unless they see it only as a vehicle's history (decision 15), its
 * vehicle with the vehicle's newest readings and those entered with the order, its lines and sums,
 * its estimate decisions, its assignees, and the statuses CALLER may move it to. Refuses an order
 * of another workshop, or outside CALLER's scope, as NOT_FOUND.
 */
export function cardOf(db: Sqlite, caller: Caller, orderId: string, now: number): WorkOrder {
  return cardWithin(db, caller, orderId, now, scopeOf(caller));
}

/**
 * The card of the order ORDER_ID as a change CALLER made left it, at NOW, without the scope check
 * (docs/modules/work-orders.md, Assignments): the change can take the order out of CALLER's scope,
 * as an assignee who takes themselves off it does. The caller must have checked, in the change's
 * transaction, that CALLER sees the order (visibleOrder), and passes the SCOPE that check found:
 * the card shows the client, and the comments of its estimate decisions, only as that scope does
 * (decision 15).
 */
export function changedCardOf(
  db: Sqlite,
  caller: Caller,
  orderId: string,
  now: number,
  scope: Scope,
): WorkOrder {
  return cardWithin(db, caller, orderId, now, {
    full: scope === 'full' ? sql`1` : sql`0`,
    visible: sql`1`,
  });
}

/** The card of the order ORDER_ID at NOW, as cardOf, if SCOPE lets CALLER see it. */
function cardWithin(
  db: Sqlite,
  caller: Caller,
  orderId: string,
  now: number,
  scope: ScopeConditions,
): WorkOrder {
  const { workshopId } = caller;
  const found =
    selectOrders(db, caller, eq(workOrders.id, orderId), scope).get() ??
    refuse({ kind: 'not-found' });
  const { order, client, vehicle } = found;
  const full = found.full === 1;
  const newest = newestReadings(db, workshopId, [order.vehicleId]).get(order.vehicleId) ?? [];
  const decisions = decisionsOf(db, workshopId, order.id);
  const lines = linesOf(db, workshopId, order.id, decisions.approvedAmounts);
  return {
    id: order.id,
    number: order.number,
    type: order.type,
    status: order.status,
    heldFrom: order.heldFrom,
    lastStatusChange: lastStatusChange(db, workshopId, order.id),
    client: full
      ? {
          id: order.clientId,
          name: client.name,
          phone: client.phone,
          archived: client.archivedAt !== null,
        }
      : null,
    vehicle: {
      id: order.vehicleId,
      make: vehicle.make,
      model: vehicle.model,
      year: vehicle.year,
      vin: vehicle.vin,
      registration: vehicle.registration,
      mileageUnit: vehicle.mileageUnit,
      archived: vehicle.archivedAt !== null,
      // Of the current unit, since a new unit starts a history of its own (VEH-005).
      lastMileage:
        newest.find(({ type, unit }) => type === 'mileage' && unit === vehicle.mileageUnit) ?? null,
      lastEngineHours:
        newest.find(({ type, unit }) => type === 'engine_hours' && unit === ENGINE_HOURS_UNIT) ??
        null,
    },
    readings: readingsOfOrder(db, workshopId, {
      vehicleId: order.vehicleId,
      workOrderId: order.id,
    }),
    complaint: order.complaint,
    condition: order.condition,
    diagnostics: order.diagnostics,
    result: order.result,
    recommendations: order.recommendations,
    dueOn: order.dueOn,
    overdue: isOverdue(order, workshopToday(db, workshopId, now)),
    items: lines.items,
    undiscountedTotal: lines.undiscountedTotal,
    discountTotal: lines.discountTotal,
    total: order.total,
    unpricedCount: lines.unpricedCount,
    currency: order.currency,
    approvedEstimate: seenDecision(decisions.approved, full),
    lastDecision: seenDecision(decisions.last, full),
    responsible: responsibleOf(found),
    performers: performersOf(db, workshopId, order.id),
    nextStatuses: [...nextStatuses(order, caller.permissions)],
    acceptedAt: order.acceptedAt,
    closedAt: order.closedAt,
    cancelledAt: order.cancelledAt,
    createdById: order.createdBy,
    createdByName: found.createdByName,
    version: order.version,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

/**
 * The newest reading of each type entered with each order of ORDERS: the order's own, so of its
 * vehicle, by (taken_on, created_at, id). One query for a whole page of orders.
 */
const NEWEST_ORDER_READINGS = `
  SELECT id, workOrderId, type, value, unit, takenOn, reason, authorId, authorName, createdAt,
    sourceType, sourceId
  FROM (
    SELECT r.id AS id, r.source_id AS workOrderId, r.type AS type, r.value AS value,
      r.unit AS unit, r.taken_on AS takenOn, r.reason AS reason, r.author_id AS authorId,
      u.display_name AS authorName, r.created_at AS createdAt, r.source_type AS sourceType,
      r.source_id AS sourceId,
      row_number() OVER (
        PARTITION BY r.source_id, r.type
        ORDER BY r.taken_on DESC, r.created_at DESC, r.id DESC
      ) AS place
    FROM vehicle_readings AS r
    JOIN users AS u ON u.workshop_id = r.workshop_id AND u.id = r.author_id
    WHERE r.workshop_id = ? AND r.source_type = 'work_order'
      AND r.vehicle_id IN (SELECT value FROM json_each(?))
      AND r.source_id IN (SELECT value FROM json_each(?))
  )
  WHERE place = 1`;

/**
 * The rows of the list for ORDERS, as CALLER sees them at NOW: each with its client unless CALLER
 * sees it only as a vehicle's history (decision 15), its vehicle, its responsible person, whether
 * it is overdue, and the newest mileage and engine hours entered with it.
 */
export function listItemsOf(
  db: Sqlite,
  caller: Caller,
  orders: readonly SelectedOrder[],
  now: number,
): WorkOrderListItem[] {
  if (orders.length === 0) return [];
  const { workshopId } = caller;
  const readings = db
    .prepare<[string, string, string], ReadingRow & { readonly workOrderId: string }>(
      NEWEST_ORDER_READINGS,
    )
    .all(
      workshopId,
      JSON.stringify([...new Set(orders.map(({ order }) => order.vehicleId))]),
      JSON.stringify(orders.map(({ order }) => order.id)),
    );
  const newest = (orderId: string, type: string) => {
    const row = readings.find(
      (reading) => reading.workOrderId === orderId && reading.type === type,
    );
    return row === undefined ? null : readingOf(row);
  };
  const today = workshopToday(db, workshopId, now);
  return orders.map((found) => {
    const { order, client, vehicle } = found;
    return {
      id: order.id,
      number: order.number,
      type: order.type,
      status: order.status,
      heldFrom: order.heldFrom,
      client: found.full === 1 ? { id: order.clientId, name: client.name } : null,
      vehicle: {
        id: order.vehicleId,
        title: vehicleTitle(vehicle),
        registration: vehicle.registration,
      },
      responsible: responsibleOf(found),
      dueOn: order.dueOn,
      overdue: isOverdue(order, today),
      acceptedAt: order.acceptedAt,
      closedAt: order.closedAt,
      total: order.total,
      currency: order.currency,
      mileage: newest(order.id, 'mileage'),
      engineHours: newest(order.id, 'engine_hours'),
    };
  });
}
