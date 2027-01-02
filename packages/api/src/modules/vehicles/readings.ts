import type { AddReadingRequest, ReadingHistory, VehicleReading } from '@motoservice/contracts';
import { newId, ormOf, postOnce, recordAudit, schema, type Sqlite } from '@motoservice/db';
import { ENGINE_HOURS_UNIT } from '@motoservice/domain';
import { and, asc, desc, eq, getTableColumns, gt, lte, type SQL } from 'drizzle-orm';
import type { Caller } from '../../platform/auth/caller.ts';
import {
  outcomeOf,
  readingOf,
  reasonOf,
  refuse,
  workshopToday,
  type Outcome,
  type PostingKey,
} from './vehicles.ts';

const { users, vehicleReadings, vehicles } = schema;

/** The readings of the workshop WORKSHOP_ID that WHERE picks, with their authors' names. */
function selectReadings(db: Sqlite, workshopId: string, where: SQL) {
  return ormOf(db)
    .select({ ...getTableColumns(vehicleReadings), authorName: users.displayName })
    .from(vehicleReadings)
    .innerJoin(
      users,
      and(eq(users.workshopId, vehicleReadings.workshopId), eq(users.id, vehicleReadings.authorId)),
    )
    .where(and(eq(vehicleReadings.workshopId, workshopId), where))
    .$dynamic();
}

/**
 * The vehicle VEHICLE_ID of the workshop WORKSHOP_ID, active or archived, as its readings need
 * it; refuses one the workshop doesn't have.
 */
function vehicleOf(db: Sqlite, workshopId: string, vehicleId: string) {
  return (
    ormOf(db)
      .select({ archivedAt: vehicles.archivedAt, mileageUnit: vehicles.mileageUnit })
      .from(vehicles)
      .where(and(eq(vehicles.workshopId, workshopId), eq(vehicles.id, vehicleId)))
      .get() ?? refuse({ kind: 'not-found' })
  );
}

/**
 * Every reading of the vehicle VEHICLE_ID of CALLER's workshop, active or archived, each with its
 * unit and author: the newest first, in the order of the history (VEH-005), by date, then by
 * entry within a date.
 */
export function listReadings(
  db: Sqlite,
  caller: Caller,
  vehicleId: string,
): Outcome<ReadingHistory> {
  return outcomeOf(() => {
    vehicleOf(db, caller.workshopId, vehicleId);
    const readings = selectReadings(db, caller.workshopId, eq(vehicleReadings.vehicleId, vehicleId))
      .orderBy(
        desc(vehicleReadings.takenOn),
        desc(vehicleReadings.createdAt),
        desc(vehicleReadings.id),
      )
      .all()
      .map(readingOf);
    return { readings };
  });
}

/** Whether TEXT, YYYY-MM-DD, is a day of the calendar: 2026-02-30 and 2026-13-01 are not. */
function isCalendarDate(text: string): boolean {
  const [year, month, day] = text.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return days !== undefined && day >= 1 && day <= days;
}

/** A reading about to join its history: the vehicle's readings of its type and unit. */
interface NewReading {
  readonly workshopId: string;
  readonly vehicleId: string;
  readonly type: string;
  readonly unit: string;
  readonly takenOn: string;
  readonly value: number;
}

/**
 * Whether READING keeps the order of its history (spec §6): it is no lower than the reading before
 * it, the last one dated on or before it, and no higher than the reading after it, the first one
 * dated after it. Equal is in order. The history is in the order (taken_on, created_at, id), so
 * the reading before it, among several of its date, is the one entered last, as it will be.
 */
function keepsOrder(db: Sqlite, reading: NewReading): boolean {
  const orm = ormOf(db);
  const history = and(
    eq(vehicleReadings.workshopId, reading.workshopId),
    eq(vehicleReadings.vehicleId, reading.vehicleId),
    eq(vehicleReadings.type, reading.type),
    eq(vehicleReadings.unit, reading.unit),
  );
  const before = orm
    .select({ value: vehicleReadings.value })
    .from(vehicleReadings)
    .where(and(history, lte(vehicleReadings.takenOn, reading.takenOn)))
    .orderBy(
      desc(vehicleReadings.takenOn),
      desc(vehicleReadings.createdAt),
      desc(vehicleReadings.id),
    )
    .limit(1)
    .get();
  const after = orm
    .select({ value: vehicleReadings.value })
    .from(vehicleReadings)
    .where(and(history, gt(vehicleReadings.takenOn, reading.takenOn)))
    .orderBy(asc(vehicleReadings.takenOn), asc(vehicleReadings.createdAt), asc(vehicleReadings.id))
    .limit(1)
    .get();
  return (
    (before === undefined || reading.value >= before.value) &&
    (after === undefined || reading.value <= after.value)
  );
}

/**
 * Adds a mileage or engine-hours reading to the active vehicle VEHICLE_ID (VEH-004, spec §6), once
 * per Idempotency-Key (add_vehicle_reading), so that the app's upload queue can retry it. Mileage
 * takes the vehicle's current unit, engine hours h. The date can't be later than today in the
 * workshop's time zone. A reading out of the order of its history needs readings.lower and a
 * reason, which it keeps; one in order keeps none. A reason with nothing to see in it is none. The
 * order is checked in the transaction that
 * adds the reading, so that two readings entered at once can't break it unseen.
 */
export function addReading(
  db: Sqlite,
  caller: Caller,
  vehicleId: string,
  request: AddReadingRequest,
  { key, now }: PostingKey,
): Outcome<VehicleReading> {
  const { workshopId } = caller;
  const posting = { workshopId, key, deviceId: caller.device.id, operation: 'add_vehicle_reading' };
  const added = outcomeOf(() => {
    if (!isCalendarDate(request.takenOn)) refuse({ kind: 'not-a-date' });
    // The vehicle is part of the request: the same key sent for another vehicle is another request.
    return postOnce(db, { ...posting, request: { vehicleId, ...request }, now }, () => {
      const vehicle = vehicleOf(db, workshopId, vehicleId);
      if (vehicle.archivedAt !== null) refuse({ kind: 'vehicle-archived' });
      const today = workshopToday(db, workshopId, now);
      if (request.takenOn > today) refuse({ kind: 'date-in-future', today });
      const unit = request.type === 'mileage' ? vehicle.mileageUnit : ENGINE_HOURS_UNIT;
      const { type, value, takenOn } = request;
      const inOrder = keepsOrder(db, { workshopId, vehicleId, type, unit, takenOn, value });
      if (!inOrder) {
        if (!caller.permissions.has('readings.lower')) {
          refuse({ kind: 'forbidden', permission: 'readings.lower' });
        }
        if (reasonOf(request.reason) === null) {
          refuse({ kind: 'reason-required', subject: 'reading' });
        }
      }
      const reason = inOrder ? null : reasonOf(request.reason);
      const id = newId(now);
      ormOf(db)
        .insert(vehicleReadings)
        .values({
          id,
          workshopId,
          vehicleId,
          type,
          value,
          unit,
          takenOn,
          sourceType: 'manual',
          sourceId: null,
          reason,
          authorId: caller.user.id,
          createdAt: now,
        })
        .run();
      recordAudit(db, {
        workshopId,
        at: now,
        actorId: caller.user.id,
        deviceId: caller.device.id,
        action: 'vehicle_reading.added',
        entityType: 'vehicle_reading',
        entityId: id,
        changes: {
          vehicle_id: [null, vehicleId],
          type: [null, type],
          value: [null, value],
          unit: [null, unit],
          taken_on: [null, takenOn],
          has_reason: [null, reason !== null],
        },
      });
      return { id };
    });
  });
  if (added.kind !== 'done') return added;
  const row = selectReadings(db, workshopId, eq(vehicleReadings.id, added.value.id)).get();
  if (row === undefined) throw new Error(`Reading ${added.value.id} is gone`);
  return { kind: 'done', value: readingOf(row) };
}
