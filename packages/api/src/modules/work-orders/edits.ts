import type { UpdateWorkOrderRequest, WorkOrder } from '@motoservice/contracts';
import { schema, transaction, updateVersioned, type Sqlite } from '@motoservice/db';
import type { Caller } from '../../platform/auth/caller.ts';
import { cardOf } from './card.ts';
import {
  auditOrder,
  checkDueOn,
  checkOpen,
  checkVersion,
  outcomeOf,
  refuse,
  textOf,
  visibleOrder,
  type OrderRow,
  type Outcome,
} from './orders.ts';

const { workOrders } = schema;

/** The texts of an order's header, which its audit entries record by name only. */
const TEXTS = ['complaint', 'condition', 'diagnostics', 'result', 'recommendations'] as const;

/** What an edit changes of an order's columns. */
type Changed = Partial<Pick<OrderRow, 'type' | 'dueOn' | (typeof TEXTS)[number]>>;

/** The audit entry's names of the columns: the database's. */
const AUDIT_NAMES = {
  type: 'type',
  dueOn: 'due_on',
  complaint: 'complaint',
  condition: 'condition',
  diagnostics: 'diagnostics',
  result: 'result',
  recommendations: 'recommendations',
} as const;

/** What REQUEST changes of the order ROW: the fields it sends with another value than ROW's. */
function changesOf(row: OrderRow, request: UpdateWorkOrderRequest): Changed {
  const changed: Changed = {};
  if (request.type !== undefined && request.type !== row.type) changed.type = request.type;
  if (request.dueOn !== undefined && request.dueOn !== row.dueOn) changed.dueOn = request.dueOn;
  for (const field of TEXTS) {
    const sent = request[field];
    if (sent !== undefined && textOf(sent) !== row[field]) changed[field] = textOf(sent);
  }
  return changed;
}

/**
 * Changes the fields REQUEST sends of the header of the order ORDER_ID (WO-004, WO-005): its type,
 * complaint, condition, diagnostics, result, recommendations and due date, as of the version it
 * read, which must match even for an edit that changes nothing; such an edit answers with the order
 * as it is, with no new version and no audit entry. An open order only, within CALLER's scope; the
 * condition is fixed once the order is accepted (decision 14). Answers with the card.
 */
export function updateWorkOrder(
  db: Sqlite,
  caller: Caller,
  orderId: string,
  request: UpdateWorkOrderRequest,
  now: number,
): Outcome<WorkOrder> {
  return outcomeOf(() => {
    // As the schema would, before anything is read.
    checkDueOn(request.dueOn);
    transaction(db, () => {
      const { row } = visibleOrder(db, caller, orderId);
      checkOpen(row);
      checkVersion(row, request.version);
      const changed = changesOf(row, request);
      if (changed.condition !== undefined && row.status !== 'draft') {
        refuse({
          kind: 'invalid',
          message:
            'condition is fixed once the order is accepted: add a comment for a later remark',
        });
      }
      const fields = Object.keys(changed) as (keyof Changed)[];
      if (fields.length === 0) return;
      updateVersioned(
        db,
        workOrders,
        { workshopId: caller.workshopId, id: row.id, version: row.version },
        { ...changed, updatedAt: now },
      );
      auditOrder(
        db,
        caller,
        {
          orderId: row.id,
          action: 'work_order.updated',
          changes: Object.fromEntries(
            fields.map((field) => [
              AUDIT_NAMES[field],
              // By name only, the texts: they can hold personal data.
              field === 'type' || field === 'dueOn' ? [row[field], changed[field]] : [null, null],
            ]),
          ),
        },
        now,
      );
    });
    return cardOf(db, caller, orderId, now);
  });
}
