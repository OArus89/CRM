import type { CreateWorkOrderRequest, WorkOrder } from '@motoservice/contracts';
import { newId, ormOf, postOnce, schema, type Sqlite } from '@motoservice/db';
import { ENGINE_HOURS_UNIT, WORK_ORDER_COUNTER } from '@motoservice/domain';
import { eq, sql } from 'drizzle-orm';
import type { Caller } from '../../platform/auth/caller.ts';
import { keepsOrder, storeReading, type NewReading } from '../vehicles/readings.ts';
import { reasonOf, workshopToday, type PostingKey } from '../vehicles/vehicles.ts';
import { checkAssignable, insertAssignments, performersOf } from './assignments.ts';
import { cardOf } from './card.ts';
import {
  auditOrder,
  checkClientAndVehicle,
  checkDueOn,
  outcomeOf,
  refuse,
  textOf,
  type Outcome,
} from './orders.ts';

const { documentCounters, workOrders, workOrderStatusHistory, workshops } = schema;

/**
 * The next number of a work order of the workshop WORKSHOP_ID (WO-001, decision 1): the first
 * create inserts the counter row, with 1, and each later one raises it. Taken in the transaction
 * of the create, so a refused create takes none, and two creates never share one.
 */
function nextNumber(db: Sqlite, workshopId: string): number {
  const counter = ormOf(db)
    .insert(documentCounters)
    .values({ workshopId, documentType: WORK_ORDER_COUNTER, lastNumber: 1 })
    .onConflictDoUpdate({
      target: [documentCounters.workshopId, documentCounters.documentType],
      set: { lastNumber: sql`${documentCounters.lastNumber} + 1` },
    })
    .returning({ lastNumber: documentCounters.lastNumber })
    .get();
  return counter.lastNumber;
}

/** The currency of the workshop WORKSHOP_ID, which an order keeps from its creation on. */
function currencyOf(db: Sqlite, workshopId: string): string {
  const workshop = ormOf(db)
    .select({ currency: workshops.currency })
    .from(workshops)
    .where(eq(workshops.id, workshopId))
    .get();
  if (workshop === undefined) throw new Error("The caller's workshop does not exist");
  return workshop.currency;
}

/** A reading at intake, placed in its history, with the reason sent with it. */
type IntakeReading = NewReading & { readonly sentReason: string | undefined };

/**
 * The readings at intake of REQUEST (spec §5 A), as they would join the histories of the vehicle
 * VEHICLE_ID: dated TODAY, mileage in the vehicle's MILEAGE_UNIT and engine hours in h, each with
 * an ID and the time NOW, which place it in its history.
 */
function intakeReadings(
  request: CreateWorkOrderRequest,
  {
    workshopId,
    vehicleId,
    mileageUnit,
  }: {
    readonly workshopId: string;
    readonly vehicleId: string;
    readonly mileageUnit: string;
  },
  today: string,
  now: number,
): IntakeReading[] {
  const sent = [
    { type: 'mileage', unit: mileageUnit, reading: request.readings?.mileage },
    { type: 'engine_hours', unit: ENGINE_HOURS_UNIT, reading: request.readings?.engineHours },
  ];
  return sent.flatMap(({ type, unit, reading }) =>
    reading === undefined
      ? []
      : [
          {
            id: newId(now),
            workshopId,
            vehicleId,
            type,
            unit,
            takenOn: today,
            createdAt: now,
            value: reading.value,
            sentReason: reading.reason,
          },
        ],
  );
}

/**
 * Creates a work order (create_work_order; WO-001…WO-005, WO-007), once per Idempotency-Key:
 * an intake, `accepted`, which sets accepted_at, or a `draft`. The client and the vehicle must be
 * active ones of the workshop, and the vehicle the client's (WO-003, spec §15 case 3). The order
 * takes the workshop's next number. Naming an assignee needs work_orders.assign, and each one must
 * be assignable (WO-007); readings at intake need readings.create, and one out of order
 * readings.lower and a reason (spec §6). Whatever refuses, nothing is kept: no order, no number
 * and no reading. Answers with the card, which a retry reads again as it is now.
 */
export function createWorkOrder(
  db: Sqlite,
  caller: Caller,
  request: CreateWorkOrderRequest,
  { key, now }: PostingKey,
): Outcome<WorkOrder> {
  const { workshopId } = caller;
  const posting = { workshopId, key, deviceId: caller.device.id, operation: 'create_work_order' };
  return outcomeOf(() => {
    // Refused before postOnce, as the schema refuses a malformed date: nothing is kept for the key.
    checkDueOn(request.dueOn);
    const { id } = postOnce(db, { ...posting, request, now }, () => {
      const responsibleId = request.responsibleId ?? null;
      const performerIds = performersOf(request.performerIds ?? []);
      const assignees = [...(responsibleId === null ? [] : [responsibleId]), ...performerIds];
      if (assignees.length > 0 && !caller.permissions.has('work_orders.assign')) {
        refuse({ kind: 'forbidden', permission: 'work_orders.assign' });
      }
      const sentReadings =
        request.readings?.mileage !== undefined || request.readings?.engineHours !== undefined;
      if (sentReadings && !caller.permissions.has('readings.create')) {
        refuse({ kind: 'forbidden', permission: 'readings.create' });
      }
      const { clientId, vehicleId, status, type } = request;
      const { mileageUnit } = checkClientAndVehicle(db, workshopId, { clientId, vehicleId });
      checkAssignable(db, workshopId, assignees);
      const readings = intakeReadings(
        request,
        { workshopId, vehicleId, mileageUnit },
        workshopToday(db, workshopId, now),
        now,
      );
      const reasons = readings.map((reading) => {
        if (keepsOrder(db, reading)) return null;
        if (!caller.permissions.has('readings.lower')) {
          refuse({ kind: 'forbidden', permission: 'readings.lower' });
        }
        return reasonOf(reading.sentReason) ?? refuse({ kind: 'reason-required' });
      });

      const orderId = newId(now);
      const complaint = textOf(request.complaint);
      const condition = textOf(request.condition);
      const dueOn = request.dueOn ?? null;
      ormOf(db)
        .insert(workOrders)
        .values({
          id: orderId,
          workshopId,
          number: nextNumber(db, workshopId),
          type,
          status,
          heldFrom: null,
          clientId,
          vehicleId,
          complaint,
          condition,
          diagnostics: null,
          result: null,
          recommendations: null,
          dueOn,
          total: 0,
          currency: currencyOf(db, workshopId),
          acceptedAt: status === 'accepted' ? now : null,
          closedAt: null,
          cancelledAt: null,
          createdBy: caller.user.id,
          version: 1,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      ormOf(db)
        .insert(workOrderStatusHistory)
        .values({
          id: newId(now),
          workshopId,
          workOrderId: orderId,
          oldStatus: null,
          newStatus: status,
          comment: null,
          authorId: caller.user.id,
          createdAt: now,
        })
        .run();
      insertAssignments(db, caller, { orderId, responsibleId, performerIds }, now);
      readings.forEach((reading, index) => {
        storeReading(db, caller, {
          ...reading,
          reason: reasons[index] ?? null,
          source: { type: 'work_order', workOrderId: orderId },
        });
      });
      auditOrder(
        db,
        caller,
        {
          orderId,
          action: 'work_order.created',
          changes: {
            type: [null, type],
            status: [null, status],
            client_id: [null, clientId],
            vehicle_id: [null, vehicleId],
            ...(dueOn !== null && { due_on: [null, dueOn] }),
            // By name only: they can hold personal data.
            ...(complaint !== null && { complaint: [null, null] }),
            ...(condition !== null && { condition: [null, null] }),
            ...(responsibleId !== null && { responsible_id: [null, responsibleId] }),
            ...(performerIds.length > 0 && { performer_ids: [null, performerIds] }),
          },
        },
        now,
      );
      // Only the id: a retry answers with the card as it is then (architecture §11).
      return { id: orderId };
    });
    return cardOf(db, caller, id, now);
  });
}
