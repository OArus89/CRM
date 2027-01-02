import type {
  CreateVehicleRequest,
  ScanResolveResponse,
  UpdateVehicleRequest,
  Vehicle,
  VehicleDuplicate,
  VehicleDuplicatesRequest,
  VehicleListQuery,
  VehiclePage,
  VehicleReading,
} from '@motoservice/contracts';
import {
  newId,
  ormOf,
  postOnce,
  recordAudit,
  schema,
  transaction,
  updateVersioned,
  type Sqlite,
} from '@motoservice/db';
import {
  ENGINE_HOURS_UNIT,
  registrationKey,
  searchWords,
  singleLine,
  titleKey,
  VEHICLE_KEY_QUERY_MIN_LENGTH,
  vinKey,
  wallClock,
  type PermissionCode,
  type ScannedCode,
} from '@motoservice/domain';
import {
  and,
  asc,
  eq,
  getTableColumns,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { Caller } from '../../platform/auth/caller.ts';
import { decodeCursor, pageLimit, pageOf } from '../../platform/paging.ts';
import { refusals, type Outcome as OutcomeOf } from '../../platform/refusals.ts';

const { clients, vehicleReadings, vehicles, workshops } = schema;

/** Why a use case of vehicles or readings refused, which its route answers as an error. */
export type Refusal =
  | { readonly kind: 'not-found' }
  | { readonly kind: 'vehicle-archived' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'client-not-found' }
  | { readonly kind: 'client-archived' }
  | { readonly kind: 'possible-duplicate' }
  | { readonly kind: 'blank-make' }
  | { readonly kind: 'year-too-late'; readonly latest: number }
  | { readonly kind: 'not-a-date' }
  | { readonly kind: 'date-too-early'; readonly earliest: string }
  | { readonly kind: 'date-in-future'; readonly today: string }
  | { readonly kind: 'forbidden'; readonly permission: PermissionCode }
  | { readonly kind: 'reason-required'; readonly subject: 'reading' | 'mileage-unit' };

/** What a use case did, or why it refused. */
export type Outcome<T> = OutcomeOf<T, Refusal>;

const vehicleRefusals = refusals<Refusal>();

/**
 * Refuses, with REFUSAL. Thrown out of a transaction, or out of `postOnce`, it rolls back what
 * the use case did, and nothing is kept for its Idempotency-Key, so that a retry, such as with
 * confirmDuplicate, runs anew.
 */
export const refuse: (refusal: Refusal) => never = vehicleRefusals.refuse;

/** What WORK returns, or the refusal it threw with `refuse`. */
export const outcomeOf: <T>(work: () => T) => Outcome<T> = vehicleRefusals.outcomeOf;

/** The Idempotency-Key a posting came with, and the server's time of it. */
export interface PostingKey {
  readonly key: string;
  readonly now: number;
}

/**
 * Today's date, YYYY-MM-DD, in the time zone of the workshop WORKSHOP_ID at NOW (architecture §9),
 * whatever the host's own zone.
 */
export function workshopToday(db: Sqlite, workshopId: string, now: number): string {
  const workshop = ormOf(db)
    .select({ timezone: workshops.timezone })
    .from(workshops)
    .where(eq(workshops.id, workshopId))
    .get();
  if (workshop === undefined) throw new Error("The caller's workshop does not exist");
  return wallClock(now, workshop.timezone).date;
}

/**
 * The reason a request gives, trimmed, or null for none: a reason with nothing to see in it is
 * none, so that it can't stand in for one where a reason is needed.
 */
export function reasonOf(reason: string | undefined): string | null {
  return reason === undefined || singleLine(reason) === '' ? null : reason.trim();
}

/** A reading as the database gives it, with the name of the user who entered it. */
export interface ReadingRow {
  readonly id: string;
  readonly type: string;
  readonly value: number;
  readonly unit: string;
  readonly takenOn: string;
  readonly reason: string | null;
  readonly authorId: string;
  readonly authorName: string;
  readonly createdAt: number;
  /** Where it came from: manual, or work_order, whose id is then the source id. */
  readonly sourceType: string;
  readonly sourceId: string | null;
}

/** A reading as a client sees it. */
export function readingOf(row: ReadingRow): VehicleReading {
  return {
    id: row.id,
    type: row.type,
    value: row.value,
    unit: row.unit,
    takenOn: row.takenOn,
    reason: row.reason,
    authorId: row.authorId,
    authorName: row.authorName,
    createdAt: row.createdAt,
    // docs/modules/work-orders.md, API: a reading entered with a work order names it.
    workOrderId: row.sourceType === 'work_order' ? row.sourceId : null,
  };
}

/**
 * The newest reading of each history of each vehicle: of each type and unit, the last in the order
 * (taken_on, created_at, id). One query for a whole page of vehicles, in plain SQL.
 */
const NEWEST_READINGS = `
  SELECT id, vehicleId, type, value, unit, takenOn, reason, authorId, authorName, createdAt,
    sourceType, sourceId
  FROM (
    SELECT r.id AS id, r.vehicle_id AS vehicleId, r.type AS type, r.value AS value,
      r.unit AS unit, r.taken_on AS takenOn, r.reason AS reason, r.author_id AS authorId,
      u.display_name AS authorName, r.created_at AS createdAt, r.source_type AS sourceType,
      r.source_id AS sourceId,
      row_number() OVER (
        PARTITION BY r.vehicle_id, r.type, r.unit
        ORDER BY r.taken_on DESC, r.created_at DESC, r.id DESC
      ) AS place
    FROM vehicle_readings AS r
    JOIN users AS u ON u.workshop_id = r.workshop_id AND u.id = r.author_id
    WHERE r.workshop_id = ? AND r.vehicle_id IN (SELECT value FROM json_each(?))
  )
  WHERE place = 1`;

/** The newest reading of each history of the vehicles VEHICLE_IDS of WORKSHOP_ID, by vehicle. */
export function newestReadings(
  db: Sqlite,
  workshopId: string,
  vehicleIds: readonly string[],
): ReadonlyMap<string, readonly VehicleReading[]> {
  const newest = new Map<string, VehicleReading[]>();
  if (vehicleIds.length === 0) return newest;
  const rows = db
    .prepare<[string, string], ReadingRow & { readonly vehicleId: string }>(NEWEST_READINGS)
    .all(workshopId, JSON.stringify(vehicleIds));
  for (const row of rows) {
    const readings = newest.get(row.vehicleId) ?? [];
    readings.push(readingOf(row));
    newest.set(row.vehicleId, readings);
  }
  return newest;
}

/** A vehicle's row, with its client's name. */
type VehicleRow = typeof vehicles.$inferSelect & { readonly clientName: string };

const vehicleColumns = { ...getTableColumns(vehicles), clientName: clients.name };

/** The vehicles of the workshop WORKSHOP_ID that WHERE picks, as `vehiclesOf` needs them. */
function selectVehicles(db: Sqlite, workshopId: string, where: SQL | undefined) {
  return ormOf(db)
    .select(vehicleColumns)
    .from(vehicles)
    .innerJoin(
      clients,
      and(eq(clients.workshopId, vehicles.workshopId), eq(clients.id, vehicles.clientId)),
    )
    .where(and(eq(vehicles.workshopId, workshopId), where))
    .$dynamic();
}

/**
 * The vehicles of ROWS as CALLER sees them: with their newest mileage, in the current unit, since a
 * new unit starts a history of its own, and their newest engine hours; and with their clients'
 * names only for a caller who holds clients.read.
 */
function vehiclesOf(db: Sqlite, caller: Caller, rows: readonly VehicleRow[]): Vehicle[] {
  const newest = newestReadings(
    db,
    caller.workshopId,
    rows.map((row) => row.id),
  );
  const showsClients = caller.permissions.has('clients.read');
  return rows.map((row) => {
    const readings = newest.get(row.id) ?? [];
    return {
      id: row.id,
      clientId: row.clientId,
      clientName: showsClients ? row.clientName : null,
      category: row.category,
      make: row.make,
      model: row.model,
      year: row.year,
      vin: row.vin,
      registration: row.registration,
      engineCc: row.engineCc,
      color: row.color,
      mileageUnit: row.mileageUnit,
      notes: row.notes,
      lastMileage:
        readings.find(({ type, unit }) => type === 'mileage' && unit === row.mileageUnit) ?? null,
      lastEngineHours:
        readings.find(({ type, unit }) => type === 'engine_hours' && unit === ENGINE_HOURS_UNIT) ??
        null,
      hasMileageReadings: readings.some(({ type }) => type === 'mileage'),
      archivedAt: row.archivedAt,
      version: row.version,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  });
}

/** The vehicle VEHICLE_ID of CALLER's workshop, active or archived, as CALLER sees it. */
function findVehicle(db: Sqlite, caller: Caller, vehicleId: string): Vehicle | undefined {
  const row = selectVehicles(db, caller.workshopId, eq(vehicles.id, vehicleId)).get();
  return row === undefined ? undefined : vehiclesOf(db, caller, [row])[0];
}

/** The vehicle VEHICLE_ID that a use case has just written, as CALLER sees it. */
function vehicleNow(db: Sqlite, caller: Caller, vehicleId: string): Vehicle {
  const vehicle = findVehicle(db, caller, vehicleId);
  if (vehicle === undefined) throw new Error(`Vehicle ${vehicleId} is gone`);
  return vehicle;
}

/** What to show for a vehicle among matches: its make, model and year. */
export function vehicleTitle(vehicle: {
  readonly make: string | null;
  readonly model: string | null;
  readonly year: number | null;
}): string {
  return [vehicle.make, vehicle.model, vehicle.year === null ? null : String(vehicle.year)]
    .filter((part) => part !== null)
    .join(' ');
}

/** What a vehicle's columns hold, but its client and its archive state. */
interface Fields {
  readonly category: string;
  readonly make: string | null;
  readonly model: string | null;
  readonly titleKey: string;
  readonly year: number | null;
  readonly vin: string | null;
  readonly vinKey: string | null;
  readonly registration: string | null;
  readonly registrationKey: string | null;
  readonly engineCc: number | null;
  readonly color: string | null;
  readonly mileageUnit: string;
  readonly notes: string | null;
}

/** The fields a create sets, or an edit changes, as its request gives them. */
type FieldsRequest = Partial<
  Pick<
    CreateVehicleRequest,
    | 'category'
    | 'make'
    | 'model'
    | 'year'
    | 'vin'
    | 'registration'
    | 'engineCc'
    | 'color'
    | 'mileageUnit'
    | 'notes'
  >
>;

/** What a vehicle holds before its create's request is applied. */
const NEW_VEHICLE: Fields = {
  category: 'other',
  make: null,
  model: null,
  titleKey: '',
  year: null,
  vin: null,
  vinKey: null,
  registration: null,
  registrationKey: null,
  engineCc: null,
  color: null,
  mileageUnit: 'km',
  notes: null,
};

/**
 * A one-line field as a column keeps it (make, model, VIN, registration number, colour): without
 * the characters that show as nothing, each control character a space, trimmed; null when nothing
 * is left.
 */
function lineOrNull(text: string | null): string | null {
  const line = text === null ? '' : singleLine(text);
  return line === '' ? null : line;
}

/** Notes as the column keeps them: as typed, or null when there is nothing to see in them. */
function notesOrNull(text: string | null): string | null {
  return text === null || singleLine(text) === '' ? null : text;
}

/**
 * The fields of a vehicle that held BEFORE, once REQUEST is applied: a field the request leaves
 * out stays as it was, blank text and null clear one, one-line fields lose what shows as nothing,
 * the VIN and the registration number are kept in capitals, and the keys of search are computed
 * from the fields. A make that comes out blank is null, which the use cases refuse.
 */
function applied(before: Fields, request: FieldsRequest): Fields {
  const make = request.make === undefined ? before.make : lineOrNull(request.make);
  const model = request.model === undefined ? before.model : lineOrNull(request.model);
  const vin =
    request.vin === undefined ? before.vin : (lineOrNull(request.vin)?.toUpperCase() ?? null);
  const registration =
    request.registration === undefined
      ? before.registration
      : (lineOrNull(request.registration)?.toUpperCase() ?? null);
  return {
    category: request.category ?? before.category,
    make,
    model,
    titleKey: titleKey(make, model),
    year: request.year === undefined ? before.year : request.year,
    vin,
    vinKey: vin === null ? null : vinKey(vin),
    registration,
    registrationKey: registration === null ? null : registrationKey(registration),
    engineCc: request.engineCc === undefined ? before.engineCc : request.engineCc,
    color: request.color === undefined ? before.color : lineOrNull(request.color),
    mileageUnit: request.mileageUnit ?? before.mileageUnit,
    notes: request.notes === undefined ? before.notes : notesOrNull(request.notes),
  };
}

/**
 * The fields an audit entry records, with their columns' names. The VIN, the registration number
 * and the notes can lead to a person, so the log records them by name only, as [null, null]
 * (CLAUDE.md, Audit).
 */
const AUDITED = [
  ['category', 'category', 'values'],
  ['make', 'make', 'values'],
  ['model', 'model', 'values'],
  ['year', 'year', 'values'],
  ['vin', 'vin', 'name'],
  ['registration', 'registration', 'name'],
  ['engineCc', 'engine_cc', 'values'],
  ['color', 'color', 'values'],
  ['mileageUnit', 'mileage_unit', 'values'],
  ['notes', 'notes', 'name'],
] as const satisfies readonly (readonly [keyof Fields, string, 'values' | 'name'])[];

type Changes = Record<string, readonly [before: unknown, after: unknown]>;

/**
 * What an audit entry records of the change from BEFORE, or from nothing for a new vehicle, to
 * AFTER: each field that changed.
 */
function changesOf(before: Fields | null, after: Fields): Changes {
  const changes: Changes = {};
  for (const [field, column, recorded] of AUDITED) {
    const old = before === null ? null : before[field];
    if (old !== after[field]) {
      changes[column] = recorded === 'values' ? [old, after[field]] : [null, null];
    }
  }
  return changes;
}

/** Refuses a model year later than next year in the time zone of the workshop WORKSHOP_ID. */
function checkYear(db: Sqlite, workshopId: string, year: number | null, now: number): void {
  if (year === null) return;
  const latest = Number(workshopToday(db, workshopId, now).slice(0, 4)) + 1;
  if (year > latest) refuse({ kind: 'year-too-late', latest });
}

/**
 * Refuses a client that the workshop WORKSHOP_ID doesn't have, or has archived: a vehicle belongs
 * to an active client.
 */
function checkClient(db: Sqlite, workshopId: string, clientId: string): void {
  const client = ormOf(db)
    .select({ archivedAt: clients.archivedAt })
    .from(clients)
    .where(and(eq(clients.workshopId, workshopId), eq(clients.id, clientId)))
    .get();
  if (client === undefined) refuse({ kind: 'client-not-found' });
  if (client.archivedAt !== null) refuse({ kind: 'client-archived' });
}

/**
 * Whether another vehicle of the workshop WORKSHOP_ID, active or archived, but EXCEPT_ID, has the
 * VIN key KEY: a possible duplicate (CLAUDE.md, Uniqueness).
 */
function sharesVin(db: Sqlite, workshopId: string, key: string | null, exceptId?: string): boolean {
  if (key === null) return false;
  const match = ormOf(db)
    .select({ id: vehicles.id })
    .from(vehicles)
    .where(
      and(
        eq(vehicles.workshopId, workshopId),
        eq(vehicles.vinKey, key),
        exceptId === undefined ? undefined : ne(vehicles.id, exceptId),
      ),
    )
    .limit(1)
    .get();
  return match !== undefined;
}

/** Whether the vehicle VEHICLE_ID has a mileage reading, in any unit. */
function hasMileage(db: Sqlite, workshopId: string, vehicleId: string): boolean {
  const reading = ormOf(db)
    .select({ id: vehicleReadings.id })
    .from(vehicleReadings)
    .where(
      and(
        eq(vehicleReadings.workshopId, workshopId),
        eq(vehicleReadings.vehicleId, vehicleId),
        eq(vehicleReadings.type, 'mileage'),
      ),
    )
    .limit(1)
    .get();
  return reading !== undefined;
}

/** KEY, the key of a query, if it is long enough to look for in VINs and registration numbers. */
function searchable(key: string | null): string | null {
  return key !== null && key.length >= VEHICLE_KEY_QUERY_MIN_LENGTH ? key : null;
}

/**
 * Whether a vehicle matches the search QUERY (VEH-003): its make and model hold every word of it;
 * or, if the query has VEHICLE_KEY_QUERY_MIN_LENGTH letters and digits or more, its VIN or
 * registration number holds the query, whatever its case, spacing and script. Undefined for a
 * query of nothing but spaces, which every vehicle matches.
 */
export function vehicleSearch(query: string): SQL | undefined {
  const words = searchWords(query);
  if (words.length === 0) return undefined;
  const vin = searchable(vinKey(query));
  const registration = searchable(registrationKey(query));
  // instr, not LIKE: LIKE reads % and _ in the query, and folds only ASCII.
  return or(
    and(...words.map((word) => sql`instr(${vehicles.titleKey}, ${word}) > 0`)),
    vin === null ? undefined : sql`instr(${vehicles.vinKey}, ${vin}) > 0`,
    registration === null
      ? undefined
      : sql`instr(${vehicles.registrationKey}, ${registration}) > 0`,
  );
}

/**
 * A page of CALLER's vehicles in make and model order (title_key, then id): the active ones, or
 * the archived ones alone, of one client or of all, that match the query, if there is one.
 */
export function listVehicles(db: Sqlite, caller: Caller, query: VehicleListQuery): VehiclePage {
  const archived = query.archived === 'true';
  // The list's name too, so that no other list's cursor is read as this one's.
  const filters = { list: 'vehicles', query: query.query, clientId: query.clientId, archived };
  const after = decodeCursor(query.cursor, filters);
  const limit = pageLimit(query.limit);
  const rows = selectVehicles(
    db,
    caller.workshopId,
    and(
      archived ? isNotNull(vehicles.archivedAt) : isNull(vehicles.archivedAt),
      query.clientId === undefined ? undefined : eq(vehicles.clientId, query.clientId),
      query.query === undefined ? undefined : vehicleSearch(query.query),
      after === undefined
        ? undefined
        : sql`(${vehicles.titleKey}, ${vehicles.id}) > (${after.key}, ${after.id})`,
    ),
  )
    .orderBy(asc(vehicles.titleKey), asc(vehicles.id))
    .limit(limit + 1)
    .all();
  const page = pageOf(rows, limit, (row) => ({ key: row.titleKey, id: row.id }), filters);
  return { items: vehiclesOf(db, caller, page.items), nextCursor: page.nextCursor };
}

/**
 * The vehicles of CALLER's workshop, active or archived, but the one being edited, whose VIN or
 * frame number is the one the request gives, whatever its case, spacing and script.
 */
export function findVehicleDuplicates(
  db: Sqlite,
  caller: Caller,
  request: VehicleDuplicatesRequest,
): VehicleDuplicate[] {
  const key = vinKey(request.vin);
  if (key === null) return [];
  const showsClients = caller.permissions.has('clients.read');
  return selectVehicles(
    db,
    caller.workshopId,
    and(
      eq(vehicles.vinKey, key),
      request.exceptVehicleId === undefined ? undefined : ne(vehicles.id, request.exceptVehicleId),
    ),
  )
    .orderBy(asc(vehicles.titleKey), asc(vehicles.id))
    .all()
    .map((row) => ({
      id: row.id,
      title: vehicleTitle(row),
      vin: row.vin,
      archived: row.archivedAt !== null,
      clientName: showsClients ? row.clientName : null,
    }));
}

/** The vehicle VEHICLE_ID of CALLER's workshop, active or archived. */
export function getVehicle(db: Sqlite, caller: Caller, vehicleId: string): Outcome<Vehicle> {
  return outcomeOf(() => findVehicle(db, caller, vehicleId) ?? refuse({ kind: 'not-found' }));
}

/**
 * Creates a vehicle for an active client of CALLER's workshop (VEH-001, VEH-002), once per
 * Idempotency-Key (create_vehicle): a retry gets the vehicle as it is now, since only its id is
 * kept. A VIN another vehicle has is a possible duplicate, which saves nothing, and stores nothing
 * for the key either, unless the request confirms it.
 */
export function createVehicle(
  db: Sqlite,
  caller: Caller,
  request: CreateVehicleRequest,
  { key, now }: PostingKey,
): Outcome<Vehicle> {
  const { workshopId } = caller;
  const { confirmDuplicate, ...sent } = request;
  const posting = {
    workshopId,
    key,
    deviceId: caller.device.id,
    operation: 'create_vehicle',
    // The vehicle as sent, but not whether a possible duplicate was confirmed. A create whose
    // answer was lost may be sent again confirmed, once the check route has found it, as a
    // duplicate of itself; it gets the vehicle it made then.
    request: sent,
    now,
  };
  const created = outcomeOf(() =>
    postOnce(db, posting, () => {
      const fields = applied(NEW_VEHICLE, sent);
      if (fields.make === null) refuse({ kind: 'blank-make' });
      checkYear(db, workshopId, fields.year, now);
      checkClient(db, workshopId, sent.clientId);
      if (confirmDuplicate !== true && sharesVin(db, workshopId, fields.vinKey)) {
        refuse({ kind: 'possible-duplicate' });
      }
      const id = newId(now);
      ormOf(db)
        .insert(vehicles)
        .values({
          id,
          workshopId,
          clientId: sent.clientId,
          ...fields,
          version: 1,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      recordAudit(db, {
        workshopId,
        at: now,
        actorId: caller.user.id,
        deviceId: caller.device.id,
        action: 'vehicle.created',
        entityType: 'vehicle',
        entityId: id,
        changes: { client_id: [null, sent.clientId], ...changesOf(null, fields) },
      });
      return { id };
    }),
  );
  if (created.kind !== 'done') return created;
  return { kind: 'done', value: vehicleNow(db, caller, created.value.id) };
}

/**
 * Changes the fields REQUEST gives of the active vehicle VEHICLE_ID, as of the version it read.
 * Moving it to another client needs an active one; a new VIN another vehicle has is a possible
 * duplicate unless the request confirms it; and a new mileage unit, once the vehicle has mileage
 * readings, needs readings.lower and a reason (spec §6). An edit that changes nothing writes
 * nothing.
 */
export function updateVehicle(
  db: Sqlite,
  caller: Caller,
  vehicleId: string,
  request: UpdateVehicleRequest,
  now: number,
): Outcome<Vehicle> {
  const { workshopId } = caller;
  return outcomeOf(() =>
    transaction(db, () => {
      const row =
        selectVehicles(db, workshopId, eq(vehicles.id, vehicleId)).get() ??
        refuse({ kind: 'not-found' });
      if (row.archivedAt !== null) refuse({ kind: 'vehicle-archived' });
      if (row.version !== request.version) refuse({ kind: 'conflict' });
      const fields = applied(row, request);
      const clientId = request.clientId ?? row.clientId;
      const reason = reasonOf(request.reason);
      if (request.make !== undefined && fields.make === null) refuse({ kind: 'blank-make' });
      if (request.year !== undefined && request.year !== row.year) {
        checkYear(db, workshopId, request.year, now);
      }
      // After mileage readings, a new unit needs readings.lower and a reason, which the audit entry
      // keeps. Before them it needs neither, and a reason sent is dropped, as an in-order reading's is.
      const unitNeedsReason =
        fields.mileageUnit !== row.mileageUnit && hasMileage(db, workshopId, row.id);
      if (unitNeedsReason) {
        if (!caller.permissions.has('readings.lower')) {
          refuse({ kind: 'forbidden', permission: 'readings.lower' });
        }
        if (reason === null) refuse({ kind: 'reason-required', subject: 'mileage-unit' });
      }
      if (clientId !== row.clientId) checkClient(db, workshopId, clientId);
      if (
        fields.vinKey !== row.vinKey &&
        request.confirmDuplicate !== true &&
        sharesVin(db, workshopId, fields.vinKey, row.id)
      ) {
        refuse({ kind: 'possible-duplicate' });
      }
      const changes: Changes = {
        ...(clientId !== row.clientId && { client_id: [row.clientId, clientId] }),
        ...changesOf(row, fields),
        ...(unitNeedsReason && { reason: [null, reason] }),
      };
      if (Object.keys(changes).length > 0) {
        updateVersioned(
          db,
          vehicles,
          { workshopId, id: row.id, version: row.version },
          { clientId, ...fields, updatedAt: now },
        );
        recordAudit(db, {
          workshopId,
          at: now,
          actorId: caller.user.id,
          deviceId: caller.device.id,
          action: 'vehicle.updated',
          entityType: 'vehicle',
          entityId: row.id,
          changes,
        });
      }
      return vehicleNow(db, caller, row.id);
    }),
  );
}

/**
 * Archives the vehicle VEHICLE_ID (ARCHIVE), or restores it, as of the version it read. A vehicle
 * in that state already is answered as it is, whatever the version, so that a retry after a lost
 * answer never looks like someone else's change.
 */
export function setVehicleArchived(
  db: Sqlite,
  caller: Caller,
  vehicleId: string,
  { archive, version }: { readonly archive: boolean; readonly version: number },
  now: number,
): Outcome<Vehicle> {
  const { workshopId } = caller;
  return outcomeOf(() =>
    transaction(db, () => {
      const row =
        selectVehicles(db, workshopId, eq(vehicles.id, vehicleId)).get() ??
        refuse({ kind: 'not-found' });
      if ((row.archivedAt !== null) !== archive) {
        if (row.version !== version) refuse({ kind: 'conflict' });
        const archivedAt = archive ? now : null;
        updateVersioned(
          db,
          vehicles,
          { workshopId, id: row.id, version },
          { archivedAt, updatedAt: now },
        );
        recordAudit(db, {
          workshopId,
          at: now,
          actorId: caller.user.id,
          deviceId: caller.device.id,
          action: archive ? 'vehicle.archived' : 'vehicle.restored',
          entityType: 'vehicle',
          entityId: row.id,
          // As the clients' entries record it (#111): the state, not the time.
          changes: { archived: [!archive, archive] },
        });
      }
      return vehicleNow(db, caller, row.id);
    }),
  );
}

type ScanMatch = ScanResolveResponse['matches'][number];

/**
 * The active vehicles of the workshop WORKSHOP_ID that a scanned code refers to (architecture
 * §14): the one a workshop label MS1:vehicle:<id> names, whatever the case of its id; and for any
 * other code, those whose VIN or frame number is the code, whatever its case, spacing and script.
 * A frame number is seldom 17 characters long, so it comes as a barcode.
 */
export function scannedVehicles(db: Sqlite, workshopId: string, scanned: ScannedCode): ScanMatch[] {
  let which: SQL;
  if (scanned.kind === 'workshop_label') {
    if (scanned.type !== 'vehicle') return [];
    // newId() writes UUIDs in lower case, and a USB scanner may turn the case of letters around:
    // the ID is compared in lower case, which keeps the primary key's index.
    which = eq(vehicles.id, scanned.id.toLowerCase());
  } else {
    const key = vinKey(scanned.kind === 'vin' ? scanned.vin : scanned.code);
    if (key === null) return [];
    which = eq(vehicles.vinKey, key);
  }
  return ormOf(db)
    .select({
      id: vehicles.id,
      make: vehicles.make,
      model: vehicles.model,
      year: vehicles.year,
    })
    .from(vehicles)
    .where(and(eq(vehicles.workshopId, workshopId), isNull(vehicles.archivedAt), which))
    .orderBy(asc(vehicles.titleKey), asc(vehicles.id))
    .all()
    .map((row) => ({ entity: 'vehicle', id: row.id, title: vehicleTitle(row) }));
}
