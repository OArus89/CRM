import type {
  AssignableUsers,
  SetWorkOrderAssignmentsRequest,
  WorkOrder,
} from '@motoservice/contracts';
import { ormOf, schema, transaction, updateVersioned, type Sqlite } from '@motoservice/db';
import { and, eq } from 'drizzle-orm';
import type { Caller } from '../../platform/auth/caller.ts';
import { activeUsersHolding } from '../users/users.ts';
import { changedCardOf } from './card.ts';
import {
  auditOrder,
  checkOpen,
  checkVersion,
  outcomeOf,
  refuse,
  visibleOrder,
  type Outcome,
} from './orders.ts';

const { workOrderAssignments, workOrders } = schema;

// The responsible person and the performers of an order (WO-007; docs/modules/work-orders.md,
// Assignments).

/**
 * The performers PERFORMER_IDS names, each once, in one order: a duplicate counts once, and the
 * order they were sent in doesn't matter.
 */
export function performersOf(performerIds: readonly string[]): string[] {
  return [...new Set(performerIds)].sort();
}

/**
 * The users an order of the workshop WORKSHOP_ID can be given to, in name order: the active users
 * who hold work_orders.read, or a code that implies it, such as work_orders.read_all, so that they
 * see the order. The users module says who they are (docs/modules/users.md, Who can be assigned to
 * work).
 */
function assignable(db: Sqlite, workshopId: string) {
  return activeUsersHolding(db, workshopId, 'work_orders.read');
}

/** The users an order can be given to, as GET /work-orders/assignees lists them (WO-007). */
export function assigneesOf(db: Sqlite, workshopId: string): AssignableUsers {
  return {
    users: assignable(db, workshopId).map(({ id, displayName }) => ({ id, name: displayName })),
  };
}

/**
 * Refuses, as ASSIGNEE_NOT_ALLOWED, any of USER_IDS an order of the workshop WORKSHOP_ID can't be
 * given to: a deactivated user, one who doesn't see work orders, and another workshop's or no one
 * (assigneesOf). A change checks the users of the assignments it adds, a user kept in a new role
 * included.
 */
export function checkAssignable(db: Sqlite, workshopId: string, userIds: readonly string[]): void {
  if (userIds.length === 0) return;
  const allowed = new Set(assignable(db, workshopId).map(({ id }) => id));
  if (userIds.some((userId) => !allowed.has(userId))) refuse({ kind: 'assignee-not-allowed' });
}

/** An assignment: a user, as the responsible person or a performer. */
interface Assignment {
  readonly userId: string;
  readonly type: 'responsible' | 'performer';
}

/** The assignments of RESPONSIBLE_ID, if not null, and of PERFORMER_IDS. */
function assignmentsOf(
  responsibleId: string | null,
  performerIds: readonly string[],
): Assignment[] {
  return [
    ...(responsibleId === null ? [] : [{ userId: responsibleId, type: 'responsible' as const }]),
    ...performerIds.map((userId) => ({ userId, type: 'performer' as const })),
  ];
}

/**
 * Assigns the order ORDER_ID to RESPONSIBLE_ID, if not null, and to PERFORMER_IDS, as CALLER at
 * NOW: in the transaction of the change, once checkAssignable let them through.
 */
export function insertAssignments(
  db: Sqlite,
  caller: Caller,
  assigned: {
    readonly orderId: string;
    readonly responsibleId: string | null;
    readonly performerIds: readonly string[];
  },
  now: number,
): void {
  insertRows(
    db,
    caller,
    assigned.orderId,
    assignmentsOf(assigned.responsibleId, assigned.performerIds),
    now,
  );
}

function insertRows(
  db: Sqlite,
  caller: Caller,
  orderId: string,
  rows: readonly Assignment[],
  now: number,
): void {
  if (rows.length === 0) return;
  ormOf(db)
    .insert(workOrderAssignments)
    .values(
      rows.map(({ userId, type }) => ({
        workshopId: caller.workshopId,
        workOrderId: orderId,
        userId,
        type,
        assignedBy: caller.user.id,
        assignedAt: now,
      })),
    )
    .run();
}

/** The responsible person of the order ORDER_ID, or null, and its performers, as performersOf. */
function assignedNow(
  db: Sqlite,
  workshopId: string,
  orderId: string,
): { readonly responsibleId: string | null; readonly performerIds: string[] } {
  const rows = ormOf(db)
    .select({ userId: workOrderAssignments.userId, type: workOrderAssignments.type })
    .from(workOrderAssignments)
    .where(
      and(
        eq(workOrderAssignments.workshopId, workshopId),
        eq(workOrderAssignments.workOrderId, orderId),
      ),
    )
    .all();
  return {
    responsibleId: rows.find(({ type }) => type === 'responsible')?.userId ?? null,
    performerIds: performersOf(
      rows.filter(({ type }) => type === 'performer').map(({ userId }) => userId),
    ),
  };
}

const keyOf = ({ userId, type }: Assignment): string => `${type}:${userId}`;

/**
 * Replaces the responsible person and the performers of the order ORDER_ID (WO-007) with those
 * REQUEST names, as of the version it read. A request that changes nothing answers with the order
 * as it is, whatever its version, so that a retry after a lost answer is safe. Only the assignments
 * it adds are checked, and a user kept in a new role is checked too: someone assigned earlier, since
 * deactivated or without the permission, stays while requests keep them in their role, and keeps
 * the time and author of their assignment, but a deactivated responsible person moved to performer
 * is ASSIGNEE_NOT_ALLOWED. An open order only, within CALLER's scope. Answers with the card as the
 * change left it, without the scope check: a user who takes themselves off the order gets it,
 * though they may see the order no more.
 */
export function setAssignments(
  db: Sqlite,
  caller: Caller,
  orderId: string,
  request: SetWorkOrderAssignmentsRequest,
  now: number,
): Outcome<WorkOrder> {
  const { workshopId } = caller;
  return outcomeOf(() => {
    const scope = transaction(db, () => {
      const { row, scope: seen } = visibleOrder(db, caller, orderId);
      checkOpen(row);
      const before = assignedNow(db, workshopId, row.id);
      const after = {
        responsibleId: request.responsibleId,
        performerIds: performersOf(request.performerIds),
      };
      const responsibleChanged = before.responsibleId !== after.responsibleId;
      const performersChanged =
        before.performerIds.join('\u0000') !== after.performerIds.join('\u0000');
      if (!responsibleChanged && !performersChanged) return seen;
      checkVersion(row, request.version);
      const kept = new Set(assignmentsOf(before.responsibleId, before.performerIds).map(keyOf));
      const wanted = assignmentsOf(after.responsibleId, after.performerIds);
      const wantedKeys = new Set(wanted.map(keyOf));
      const added = wanted.filter((assignment) => !kept.has(keyOf(assignment)));
      checkAssignable(db, workshopId, [...new Set(added.map(({ userId }) => userId))]);
      // The rows of users who leave go first: the one responsible person's included, whose
      // successor the partial unique index would refuse otherwise.
      for (const gone of assignmentsOf(before.responsibleId, before.performerIds)) {
        if (wantedKeys.has(keyOf(gone))) continue;
        ormOf(db)
          .delete(workOrderAssignments)
          .where(
            and(
              eq(workOrderAssignments.workshopId, workshopId),
              eq(workOrderAssignments.workOrderId, row.id),
              eq(workOrderAssignments.userId, gone.userId),
              eq(workOrderAssignments.type, gone.type),
            ),
          )
          .run();
      }
      insertRows(db, caller, row.id, added, now);
      updateVersioned(
        db,
        workOrders,
        { workshopId, id: row.id, version: row.version },
        { updatedAt: now },
      );
      auditOrder(
        db,
        caller,
        {
          orderId: row.id,
          action: 'work_order.assignments_changed',
          changes: {
            ...(responsibleChanged && {
              responsible_id: [before.responsibleId, after.responsibleId],
            }),
            ...(performersChanged && { performer_ids: [before.performerIds, after.performerIds] }),
          },
        },
        now,
      );
      return seen;
    });
    return changedCardOf(db, caller, orderId, now, scope);
  });
}
