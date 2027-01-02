// The acceptance criteria of docs/modules/vehicles.md, 1 to 13, through the routes. Criterion 14
// is the web client's. Scanning is in modules/scan/routes.test.ts.
import {
  errorResponse,
  readingHistory,
  vehicle,
  vehicleDuplicates,
  vehiclePage,
  vehicleReading,
  type Vehicle,
  type VehicleReading,
} from '@motoservice/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeCursor } from '../../platform/paging.ts';
import {
  addClient,
  addReading,
  addUser,
  addVehicle,
  addWorkOrder,
  addWorkshop,
  buildTestApi,
  signedInAs,
  TEST_NOW,
  type TestApi,
} from '../../testing.ts';

// Cyrillic text, escaped: code holds no Cyrillic (CLAUDE.md, Language rules).
/** The make "Ural", and the search "ural" in lowercase. */
const URAL = '\u0423\u0440\u0430\u043b';
const URAL_SEARCH = '\u0443\u0440\u0430\u043b';
/** The plate "1234 AV 77" in Cyrillic capitals, and in Cyrillic small letters. */
const PLATE = '1234 \u0410\u0412 77';
const PLATE_TYPED = '1234 \u0430\u0432 77';

const VIN = 'JH2PC40A0XM000001';

/** A zero-width space, a soft hyphen and a left-to-right mark: characters that show as nothing. */
const ZERO_WIDTH_SPACE = '\u200b';
const SOFT_HYPHEN = '\u00ad';
const LEFT_TO_RIGHT_MARK = '\u200e';

let api: TestApi;
let clientId: string;
/** Holds vehicles.*, readings.create and clients.read, but not readings.lower. */
let receptionist: Record<string, string>;

beforeEach(async () => {
  api = await buildTestApi();
  clientId = addClient(api.db, api.workshopId, { name: 'Anna Test' });
  receptionist = await signedInAs(api, { login: 'receptionist', presets: ['receptionist'] });
});

afterEach(async () => {
  await api.app.close();
});

let keys = 0;

/** A new Idempotency-Key, as a client makes one for each new posting. */
function newKey(): string {
  keys += 1;
  return `test-key-${keys}`;
}

function errorCode(response: { json: () => unknown }): string {
  return errorResponse.parse(response.json()).error.code;
}

function createVehicle(
  payload: object,
  {
    headers = receptionist,
    key = newKey(),
  }: { headers?: Record<string, string>; key?: string } = {},
) {
  return api.app.inject({
    method: 'POST',
    url: '/api/v1/vehicles',
    headers: { ...headers, 'idempotency-key': key },
    payload,
  });
}

/** A Honda of the client created through the route, with the fields PAYLOAD adds. */
async function createdVehicle(payload: object = {}): Promise<Vehicle> {
  const response = await createVehicle({
    clientId,
    category: 'motorcycle',
    make: 'Honda',
    ...payload,
  });
  expect(response.statusCode).toBe(201);
  return vehicle.parse(response.json());
}

async function listVehicles(query: Record<string, string> = {}, headers = receptionist) {
  const response = await api.app.inject({ method: 'GET', url: '/api/v1/vehicles', query, headers });
  expect(response.statusCode).toBe(200);
  return vehiclePage.parse(response.json());
}

function getVehicle(vehicleId: string, headers = receptionist) {
  return api.app.inject({ method: 'GET', url: `/api/v1/vehicles/${vehicleId}`, headers });
}

async function card(vehicleId: string, headers = receptionist): Promise<Vehicle> {
  const response = await getVehicle(vehicleId, headers);
  expect(response.statusCode).toBe(200);
  return vehicle.parse(response.json());
}

function editVehicle(vehicleId: string, payload: object, headers = receptionist) {
  return api.app.inject({
    method: 'PATCH',
    url: `/api/v1/vehicles/${vehicleId}`,
    headers,
    payload,
  });
}

function archive(vehicleId: string, version: number, headers = receptionist) {
  return api.app.inject({
    method: 'POST',
    url: `/api/v1/vehicles/${vehicleId}/archive`,
    headers,
    payload: { version },
  });
}

function restore(vehicleId: string, version: number, headers = receptionist) {
  return api.app.inject({
    method: 'POST',
    url: `/api/v1/vehicles/${vehicleId}/restore`,
    headers,
    payload: { version },
  });
}

function findDuplicates(payload: object, headers = receptionist) {
  return api.app.inject({
    method: 'POST',
    url: '/api/v1/vehicles/duplicates',
    headers,
    payload,
  });
}

function addReadingTo(
  vehicleId: string,
  payload: object,
  {
    headers = receptionist,
    key = newKey(),
  }: { headers?: Record<string, string>; key?: string } = {},
) {
  return api.app.inject({
    method: 'POST',
    url: `/api/v1/vehicles/${vehicleId}/readings`,
    headers: { ...headers, 'idempotency-key': key },
    payload,
  });
}

function readingsOf(vehicleId: string, headers = receptionist) {
  return api.app.inject({ method: 'GET', url: `/api/v1/vehicles/${vehicleId}/readings`, headers });
}

async function historyOf(vehicleId: string): Promise<VehicleReading[]> {
  const response = await readingsOf(vehicleId);
  expect(response.statusCode).toBe(200);
  return readingHistory.parse(response.json()).readings;
}

interface AuditRow {
  readonly action: string;
  readonly actor_id: string | null;
  readonly device_id: string | null;
  readonly at: number;
  readonly changes: string | null;
}

/** The audit entries of the entity ENTITY_ID, the oldest first. */
function auditOf(entityId: string): AuditRow[] {
  return api.db
    .prepare<[string], AuditRow>(
      'SELECT action, actor_id, device_id, at, changes FROM audit_log WHERE entity_id = ? ORDER BY at, id',
    )
    .all(entityId);
}

/** The changes an audit entry records. */
function changesIn(entry: AuditRow | undefined): unknown {
  return JSON.parse(entry?.changes ?? 'null');
}

/** The id of the user with LOGIN. */
function userId(login: string): string {
  const row = api.db
    .prepare<[string], { id: string }>('SELECT id FROM users WHERE login = ?')
    .get(login);
  if (row === undefined) throw new Error(`No user ${login}`);
  return row.id;
}

function count(table: 'vehicles' | 'operations' | 'vehicle_readings'): number {
  return api.db.prepare<[], { n: number }>(`SELECT count(*) AS n FROM ${table}`).get()?.n ?? 0;
}

const idsOf = (vehicles: readonly { readonly id: string }[]) => vehicles.map(({ id }) => id);

describe('creating a vehicle (criterion 1)', () => {
  it("adds it to the list and to its client's vehicles, and audits it without its VIN or plate", async () => {
    const created = await createdVehicle({
      model: 'CB500X',
      year: 2021,
      vin: 'jh2 pc40a0xm000001',
      registration: PLATE_TYPED,
    });
    const otherClient = addClient(api.db, api.workshopId, { name: 'Boris Test' });

    expect(created).toEqual({
      id: created.id,
      clientId,
      clientName: 'Anna Test',
      category: 'motorcycle',
      make: 'Honda',
      model: 'CB500X',
      year: 2021,
      vin: 'JH2 PC40A0XM000001',
      registration: PLATE,
      engineCc: null,
      color: null,
      mileageUnit: 'km',
      notes: null,
      lastMileage: null,
      lastEngineHours: null,
      hasMileageReadings: false,
      archivedAt: null,
      version: 1,
      createdAt: TEST_NOW,
      updatedAt: TEST_NOW,
    });
    expect(idsOf((await listVehicles()).items)).toEqual([created.id]);
    expect(idsOf((await listVehicles({ clientId })).items)).toEqual([created.id]);
    expect((await listVehicles({ clientId: otherClient })).items).toEqual([]);

    const [entry, ...more] = auditOf(created.id);
    expect(more).toEqual([]);
    expect(entry).toMatchObject({
      action: 'vehicle.created',
      actor_id: userId('receptionist'),
      at: TEST_NOW,
    });
    expect(entry?.device_id).not.toBeNull();
    expect(changesIn(entry)).toEqual({
      client_id: [null, clientId],
      category: [null, 'motorcycle'],
      make: [null, 'Honda'],
      model: [null, 'CB500X'],
      year: [null, 2021],
      vin: [null, null],
      registration: [null, null],
      mileage_unit: [null, 'km'],
    });
    expect(entry?.changes).not.toMatch(/PC40|1234/);
  });

  it('keeps blank fields as null, and takes every field the card has', async () => {
    const created = await createdVehicle({
      category: 'snowmobile',
      model: '  ',
      vin: '',
      registration: null,
      engineCc: 800,
      color: ' Red ',
      mileageUnit: 'mi',
      notes: '   ',
    });

    expect(created).toMatchObject({
      category: 'snowmobile',
      model: null,
      vin: null,
      registration: null,
      engineCc: 800,
      color: 'Red',
      mileageUnit: 'mi',
      notes: null,
    });
  });

  it('keeps one-line fields without what shows as nothing, and refuses a blank make', async () => {
    const created = await createdVehicle({
      make: `Hon${ZERO_WIDTH_SPACE}da`,
      model: 'CB500X\tABS',
      vin: `${LEFT_TO_RIGHT_MARK}jh2pc40a0xm${SOFT_HYPHEN}000001`,
      registration: `1234${ZERO_WIDTH_SPACE} ab\n77`,
      color: `${SOFT_HYPHEN}Red`,
      notes: `${ZERO_WIDTH_SPACE} `,
    });
    const unseen = `${ZERO_WIDTH_SPACE}${SOFT_HYPHEN}`;

    const blank = await createVehicle({ clientId, category: 'atv', make: unseen });
    const blankEdit = await editVehicle(created.id, { version: 1, make: unseen });

    expect(created).toMatchObject({
      make: 'Honda',
      model: 'CB500X ABS',
      vin: VIN,
      registration: '1234 AB 77',
      color: 'Red',
      notes: null,
    });
    expect(idsOf((await listVehicles({ query: 'honda cb500x' })).items)).toEqual([created.id]);
    expect(idsOf((await listVehicles({ query: '1234ab77' })).items)).toEqual([created.id]);
    expect([blank.statusCode, errorCode(blank)]).toEqual([400, 'VALIDATION_FAILED']);
    expect([blankEdit.statusCode, errorCode(blankEdit)]).toEqual([400, 'VALIDATION_FAILED']);
    expect(count('vehicles')).toBe(1);
  });

  it('needs an active client of the workshop (criteria 9, 11)', async () => {
    const archivedClient = addClient(api.db, api.workshopId, { archivedAt: TEST_NOW });
    const otherWorkshop = addWorkshop(api.db, 'Other workshop');
    const theirClient = addClient(api.db, otherWorkshop);

    const answers = await Promise.all(
      [archivedClient, theirClient, 'no-such-client'].map(async (id) => {
        const response = await createVehicle({ clientId: id, category: 'atv', make: 'Honda' });
        return [response.statusCode, errorCode(response)];
      }),
    );

    expect(answers).toEqual([
      [422, 'CLIENT_ARCHIVED'],
      [422, 'CLIENT_NOT_FOUND'],
      [422, 'CLIENT_NOT_FOUND'],
    ]);
    expect(count('vehicles')).toBe(0);
    expect(count('operations')).toBe(0);
  });

  it("takes a model year up to next year in the workshop's time zone", async () => {
    // 22:00 UTC on 31 December 2026 is already 2027 in Moscow, the workshop's zone.
    api.clock.now = Date.UTC(2026, 11, 31, 22);
    const headers = await signedInAs(api, { login: 'late', presets: ['receptionist'] });
    const body = { clientId, category: 'motorcycle', make: 'Honda' };

    const nextYear = await createVehicle({ ...body, year: 2028 }, { headers });
    const later = await createVehicle({ ...body, year: 2029 }, { headers });

    expect(nextYear.statusCode).toBe(201);
    expect([later.statusCode, errorCode(later)]).toEqual([400, 'VALIDATION_FAILED']);
  });

  it('posts once per Idempotency-Key, and keeps only the new id for a retry', async () => {
    const key = newKey();
    const body = { clientId, category: 'motorcycle', make: 'Honda', vin: VIN };

    const first = await createVehicle(body, { key });
    const retry = await createVehicle(body, { key });
    const otherRequest = await createVehicle({ ...body, make: 'Yamaha' }, { key });
    const noKey = await api.app.inject({
      method: 'POST',
      url: '/api/v1/vehicles',
      headers: receptionist,
      payload: body,
    });

    expect([first.statusCode, retry.statusCode]).toEqual([201, 201]);
    const { id } = vehicle.parse(first.json());
    // The retry is not a duplicate of itself.
    expect(vehicle.parse(retry.json()).id).toBe(id);
    expect(count('vehicles')).toBe(1);
    expect(
      api.db
        .prepare<[], { operation: string; result: string }>(
          'SELECT operation, result FROM operations',
        )
        .all(),
    ).toEqual([{ operation: 'create_vehicle', result: JSON.stringify({ id }) }]);
    expect([otherRequest.statusCode, errorCode(otherRequest)]).toEqual([
      422,
      'IDEMPOTENCY_KEY_REUSED',
    ]);
    expect([noKey.statusCode, errorCode(noKey)]).toEqual([400, 'VALIDATION_FAILED']);
  });
});

describe('searching the list (criterion 2)', () => {
  it('finds a vehicle by its VIN or plate, whatever the case, spacing and script', async () => {
    const found = await createdVehicle({ model: 'CB500X', vin: VIN, registration: PLATE });
    await createdVehicle({ make: 'Yamaha', vin: 'JYARN23E0FA000002', registration: 'A 777 BC 99' });

    for (const query of ['xm000001', 'jh2 pc40', '1234-ab-77', '1234ab77', PLATE]) {
      expect(idsOf((await listVehicles({ query })).items), query).toEqual([found.id]);
    }
    expect((await listVehicles({ query: 'xm000003' })).items).toEqual([]);
  });

  it('searches VINs and plates only by 3 letters and digits or more', async () => {
    const found = await createdVehicle({ vin: VIN, registration: 'A 777 BC 99' });

    // Both are in the plate, but so short they would be in most plates.
    expect((await listVehicles({ query: '77' })).items).toEqual([]);
    expect((await listVehicles({ query: 'a7' })).items).toEqual([]);
    expect(idsOf((await listVehicles({ query: '777' })).items)).toEqual([found.id]);
    expect(idsOf((await listVehicles({ query: 'xm0' })).items)).toEqual([found.id]);
  });

  it('finds a vehicle by every word of its make and model, in any script', async () => {
    const honda = await createdVehicle({ model: 'CB500X' });
    const ural = await createdVehicle({ make: URAL, model: 'Gear-Up' });
    await createdVehicle({ make: 'Honda', model: 'Africa Twin' });

    expect(idsOf((await listVehicles({ query: 'honda cb' })).items)).toEqual([honda.id]);
    expect(idsOf((await listVehicles({ query: 'CB500' })).items)).toEqual([honda.id]);
    expect(idsOf((await listVehicles({ query: URAL_SEARCH })).items)).toEqual([ural.id]);
    expect(idsOf((await listVehicles({ query: `gear ${URAL_SEARCH}` })).items)).toEqual([ural.id]);
    expect((await listVehicles({ query: 'honda gear' })).items).toEqual([]);
  });

  it('lists every spelling of a make together, in make and model order', async () => {
    const yamaha = await createdVehicle({ make: 'Yamaha' });
    const lower = await createdVehicle({ make: 'honda' });
    const upper = await createdVehicle({ make: 'HONDA' });
    const title = await createdVehicle({ make: 'Honda' });
    const ural = await createdVehicle({ make: URAL });

    expect(idsOf((await listVehicles()).items)).toEqual([
      lower.id,
      upper.id,
      title.id,
      yamaha.id,
      ural.id,
    ]);
  });

  it('lists the archive alone with archived=true, and a blank query lists everything', async () => {
    const active = await createdVehicle();
    const archived = addVehicle(api.db, api.workshopId, clientId, { archivedAt: TEST_NOW });

    expect(idsOf((await listVehicles()).items)).toEqual([active.id]);
    expect(idsOf((await listVehicles({ query: '   ' })).items)).toEqual([active.id]);
    expect(idsOf((await listVehicles({ archived: 'true' })).items)).toEqual([archived]);
    expect(idsOf((await listVehicles({ archived: 'false', clientId })).items)).toEqual([active.id]);
  });

  it('reads a page at a time, each vehicle once, and refuses a cursor made for other filters', async () => {
    const ids = ['E', 'A', 'D', 'B', 'C'].map((make) =>
      addVehicle(api.db, api.workshopId, clientId, { make, model: null }),
    );
    const inOrder = [ids[1], ids[3], ids[4], ids[2], ids[0]];

    const first = await listVehicles({ limit: '2' });
    const second = await listVehicles({ limit: '2', cursor: first.nextCursor ?? '' });
    const third = await listVehicles({ limit: '2', cursor: second.nextCursor ?? '' });
    const otherQuery = await api.app.inject({
      method: 'GET',
      url: '/api/v1/vehicles',
      query: { limit: '2', query: 'a', cursor: first.nextCursor ?? '' },
      headers: receptionist,
    });

    expect([first, second, third].map(({ items }) => idsOf(items))).toEqual([
      inOrder.slice(0, 2),
      inOrder.slice(2, 4),
      inOrder.slice(4),
    ]);
    expect(third.nextCursor).toBeNull();
    expect([otherQuery.statusCode, errorCode(otherQuery)]).toEqual([400, 'BAD_REQUEST']);
  });

  it('pages on past a boundary between vehicles of one make and model, in the order of their ids', async () => {
    const same = [1, 2, 3].map(() => addVehicle(api.db, api.workshopId, clientId));
    const yamaha = addVehicle(api.db, api.workshopId, clientId, { make: 'Yamaha', model: null });

    const first = await listVehicles({ limit: '2' });
    const second = await listVehicles({ limit: '2', cursor: first.nextCursor ?? '' });

    // The first page ends between two vehicles whose title_key is the same.
    expect(idsOf(first.items)).toEqual([same[0], same[1]]);
    expect(idsOf(second.items)).toEqual([same[2], yamaha]);
    expect(second.nextCursor).toBeNull();
  });

  it("refuses another list's cursor, though it was made for no filters either", async () => {
    addVehicle(api.db, api.workshopId, clientId);
    const answers = await Promise.all(
      [{ list: 'clients', archived: false }, { archived: false }].map(async (filters) => {
        const response = await api.app.inject({
          method: 'GET',
          url: '/api/v1/vehicles',
          query: { cursor: encodeCursor({ key: 'anna test', id: clientId }, filters) },
          headers: receptionist,
        });
        return [response.statusCode, errorCode(response)];
      }),
    );

    expect(answers).toEqual([
      [400, 'BAD_REQUEST'],
      [400, 'BAD_REQUEST'],
    ]);
  });

  it("gives each vehicle's newest readings, and its client's name only with clients.read", async () => {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    const authorId = await addUser(api.db, api.workshopId, { login: 'author' });
    const reading = (value: number, takenOn: string, more: object = {}) =>
      addReading(api.db, api.workshopId, vehicleId, authorId, { value, takenOn, ...more });
    reading(10_000, '2026-11-01');
    const newestMileage = reading(12_345, '2026-12-01');
    // Newer, but in miles, a unit the vehicle had before: its own history.
    reading(9_000, '2026-12-20', { unit: 'mi' });
    reading(1_240, '2026-12-10', { type: 'engine_hours', createdAt: TEST_NOW - 1000 });
    // The same date, entered later: the newest.
    const newestHours = reading(1_234, '2026-12-10', { type: 'engine_hours' });
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });

    const [listed] = (await listVehicles()).items;
    const theirs = await card(vehicleId, mechanic);

    expect(listed).toEqual(await card(vehicleId));
    expect(listed).toMatchObject({
      clientName: 'Anna Test',
      lastMileage: {
        id: newestMileage,
        type: 'mileage',
        value: 12_345,
        unit: 'km',
        takenOn: '2026-12-01',
        reason: null,
        authorId,
        authorName: 'author',
        createdAt: TEST_NOW,
      },
      lastEngineHours: { id: newestHours, value: 1_234, unit: 'h' },
      hasMileageReadings: true,
    });
    expect(theirs.clientName).toBeNull();
    expect(theirs.lastMileage?.id).toBe(newestMileage);
  });
});

describe('the duplicate VIN check (criterion 3)', () => {
  it('finds an archived vehicle with the same VIN written with spaces', async () => {
    const archived = addVehicle(api.db, api.workshopId, clientId, {
      model: 'CB500X',
      year: 2021,
      vin: VIN,
      archivedAt: TEST_NOW,
    });
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });

    const response = await findDuplicates({ vin: 'jh2 pc40a0 xm000001' });
    const forMechanic = await findDuplicates({ vin: VIN }, mechanic);
    const exceptItself = await findDuplicates({ vin: VIN, exceptVehicleId: archived });
    const noKey = await findDuplicates({ vin: '--' });

    expect(response.statusCode).toBe(200);
    expect(vehicleDuplicates.parse(response.json())).toEqual({
      matches: [
        {
          id: archived,
          title: 'Honda CB500X 2021',
          vin: VIN,
          archived: true,
          clientName: 'Anna Test',
        },
      ],
    });
    expect(vehicleDuplicates.parse(forMechanic.json()).matches[0]?.clientName).toBeNull();
    expect(vehicleDuplicates.parse(exceptItself.json()).matches).toEqual([]);
    expect(vehicleDuplicates.parse(noKey.json()).matches).toEqual([]);
  });

  it('refuses a create with that VIN unless it is confirmed, and then saves it', async () => {
    addVehicle(api.db, api.workshopId, clientId, { vin: VIN, archivedAt: TEST_NOW });
    const key = newKey();
    const body = { clientId, category: 'motorcycle', make: 'Honda', vin: 'jh2pc40a0xm000001' };

    const refused = await createVehicle(body, { key });
    const saved = await createVehicle({ ...body, confirmDuplicate: true }, { key });

    expect([refused.statusCode, errorCode(refused)]).toEqual([409, 'POSSIBLE_DUPLICATE']);
    expect(saved.statusCode).toBe(201);
    expect(vehicle.parse(saved.json()).vin).toBe(VIN);
    expect(count('vehicles')).toBe(2);
  });

  it('gives a retry the vehicle it made, though the vehicle is a duplicate of it now', async () => {
    const key = newKey();
    const body = { clientId, category: 'motorcycle', make: 'Honda', vin: VIN };
    const first = await createVehicle(body, { key });
    expect(first.statusCode).toBe(201);

    // The answer was lost; the form asks the check route again, which finds the vehicle itself,
    // and the user saves anyway, with the same key. Or the form sends it again as it was.
    const confirmed = await createVehicle({ ...body, confirmDuplicate: true }, { key });
    const unconfirmed = await createVehicle(body, { key });

    for (const retry of [confirmed, unconfirmed]) {
      expect(retry.statusCode).toBe(201);
      expect(retry.json()).toEqual(first.json());
    }
    expect(count('vehicles')).toBe(1);
  });

  it("saves a VIN that only another workshop's vehicle has, with no confirmation", async () => {
    const otherWorkshop = addWorkshop(api.db, 'Other workshop');
    addVehicle(api.db, otherWorkshop, addClient(api.db, otherWorkshop), { vin: VIN });

    const response = await createVehicle({
      clientId,
      category: 'motorcycle',
      make: 'Honda',
      vin: VIN,
    });

    expect(response.statusCode).toBe(201);
    expect(count('vehicles')).toBe(2);
  });
});

describe('a vehicle card', () => {
  it("shows an archived vehicle too, and no other workshop's", async () => {
    const archived = addVehicle(api.db, api.workshopId, clientId, { archivedAt: TEST_NOW });
    const otherWorkshop = addWorkshop(api.db, 'Other workshop');
    const theirs = addVehicle(api.db, otherWorkshop, addClient(api.db, otherWorkshop));

    const unknown = await getVehicle('no-such-vehicle');
    const other = await getVehicle(theirs);

    expect((await card(archived)).archivedAt).toBe(TEST_NOW);
    expect([unknown.statusCode, errorCode(unknown)]).toEqual([404, 'NOT_FOUND']);
    expect([other.statusCode, errorCode(other)]).toEqual([404, 'NOT_FOUND']);
  });
});

describe('editing a vehicle', () => {
  it('changes the fields sent, keeps the others, and finds it by the new ones', async () => {
    const created = await createdVehicle({ model: 'CB500X', year: 2021, color: 'Red', notes: 'x' });
    api.clock.now = TEST_NOW + 1000;

    const response = await editVehicle(created.id, {
      version: 1,
      make: 'Yamaha',
      model: 'Tenere 700',
      vin: 'jyadm07y0ma000003',
      registration: PLATE_TYPED,
      color: '',
      notes: null,
    });

    expect(response.statusCode).toBe(200);
    expect(vehicle.parse(response.json())).toEqual({
      ...created,
      make: 'Yamaha',
      model: 'Tenere 700',
      vin: 'JYADM07Y0MA000003',
      registration: PLATE,
      color: null,
      notes: null,
      version: 2,
      updatedAt: TEST_NOW + 1000,
    });
    expect(idsOf((await listVehicles({ query: 'tenere' })).items)).toEqual([created.id]);
    expect(idsOf((await listVehicles({ query: 'ma000003' })).items)).toEqual([created.id]);
    expect(idsOf((await listVehicles({ query: '1234ab' })).items)).toEqual([created.id]);
    expect((await listVehicles({ query: 'cb500x' })).items).toEqual([]);
    expect(changesIn(auditOf(created.id)[1])).toEqual({
      make: ['Honda', 'Yamaha'],
      model: ['CB500X', 'Tenere 700'],
      vin: [null, null],
      registration: [null, null],
      color: ['Red', null],
      notes: [null, null],
    });
  });

  it('writes nothing for an edit that changes nothing', async () => {
    const created = await createdVehicle({ model: 'CB500X', vin: VIN });

    const response = await editVehicle(created.id, {
      version: 1,
      make: 'Honda',
      model: 'CB500X',
      vin: VIN.toLowerCase(),
    });

    expect(response.statusCode).toBe(200);
    expect(vehicle.parse(response.json())).toEqual(created);
    expect(auditOf(created.id)).toHaveLength(1);
  });

  it('moves it to another active client, and audits both (criterion 9)', async () => {
    const created = await createdVehicle();
    const boris = addClient(api.db, api.workshopId, { name: 'Boris Test' });
    const archivedClient = addClient(api.db, api.workshopId, { archivedAt: TEST_NOW });
    const otherWorkshop = addWorkshop(api.db, 'Other workshop');
    const theirClient = addClient(api.db, otherWorkshop);
    api.clock.now = TEST_NOW + 1000;

    const toArchived = await editVehicle(created.id, { version: 1, clientId: archivedClient });
    const toTheirs = await editVehicle(created.id, { version: 1, clientId: theirClient });
    const moved = await editVehicle(created.id, { version: 1, clientId: boris });

    expect([toArchived.statusCode, errorCode(toArchived)]).toEqual([422, 'CLIENT_ARCHIVED']);
    expect([toTheirs.statusCode, errorCode(toTheirs)]).toEqual([422, 'CLIENT_NOT_FOUND']);
    expect(moved.statusCode).toBe(200);
    expect(await card(created.id)).toMatchObject({ clientId: boris, clientName: 'Boris Test' });
    expect(idsOf((await listVehicles({ clientId: boris })).items)).toEqual([created.id]);
    const entry = auditOf(created.id)[1];
    expect(entry).toMatchObject({
      action: 'vehicle.updated',
      actor_id: userId('receptionist'),
      at: TEST_NOW + 1000,
    });
    expect(changesIn(entry)).toEqual({ client_id: [clientId, boris] });
  });

  it('edits a vehicle whose client was archived, while it stays with that client', async () => {
    const created = await createdVehicle();
    api.db.prepare('UPDATE clients SET archived_at = ? WHERE id = ?').run(TEST_NOW, clientId);

    const response = await editVehicle(created.id, { version: 1, clientId, color: 'Blue' });

    expect(response.statusCode).toBe(200);
    expect(vehicle.parse(response.json())).toMatchObject({ clientId, color: 'Blue' });
  });

  it('gives the second of two edits of one version a conflict (criterion 13)', async () => {
    const created = await createdVehicle();
    const other = await signedInAs(api, { login: 'other', presets: ['receptionist'] });

    const first = await editVehicle(created.id, { version: 1, color: 'Red' });
    const second = await editVehicle(created.id, { version: 1, color: 'Blue' }, other);

    expect(first.statusCode).toBe(200);
    expect([second.statusCode, errorCode(second)]).toEqual([409, 'CONFLICT']);
    expect(await card(created.id)).toMatchObject({ color: 'Red', version: 2 });
  });

  it('refuses an archived vehicle, whatever the version, and an unknown one', async () => {
    const archived = addVehicle(api.db, api.workshopId, clientId, { archivedAt: TEST_NOW });

    const sameVersion = await editVehicle(archived, { version: 1, color: 'Red' });
    const oldVersion = await editVehicle(archived, { version: 0, color: 'Red' });
    const unknown = await editVehicle('no-such-vehicle', { version: 1, color: 'Red' });

    expect([sameVersion.statusCode, errorCode(sameVersion)]).toEqual([422, 'VEHICLE_ARCHIVED']);
    expect([oldVersion.statusCode, errorCode(oldVersion)]).toEqual([422, 'VEHICLE_ARCHIVED']);
    expect([unknown.statusCode, errorCode(unknown)]).toEqual([404, 'NOT_FOUND']);
  });

  it('checks a VIN it changes for duplicates, and only then', async () => {
    addVehicle(api.db, api.workshopId, clientId, { vin: VIN });
    const created = await createdVehicle();
    const sharing = addVehicle(api.db, api.workshopId, clientId, { vin: 'JH2 PC40A0 XM000001' });

    const refused = await editVehicle(created.id, { version: 1, vin: VIN });
    const unchanged = await card(created.id);
    const confirmed = await editVehicle(created.id, {
      version: 1,
      vin: VIN,
      confirmDuplicate: true,
    });
    // Its VIN's key doesn't change, so the duplicate accepted before doesn't come up again.
    const respaced = await editVehicle(sharing, { version: 1, vin: VIN, color: 'Red' });

    expect([refused.statusCode, errorCode(refused)]).toEqual([409, 'POSSIBLE_DUPLICATE']);
    expect(unchanged).toMatchObject({ vin: null, version: 1 });
    expect(confirmed.statusCode).toBe(200);
    expect(respaced.statusCode).toBe(200);
  });

  it('refuses a model year after next year', async () => {
    const created = await createdVehicle();

    const response = await editVehicle(created.id, { version: 1, year: 2028 });

    expect([response.statusCode, errorCode(response)]).toEqual([400, 'VALIDATION_FAILED']);
  });
});

describe('the mileage unit (criterion 8)', () => {
  it('changes freely while the vehicle has no mileage reading', async () => {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    const authorId = await addUser(api.db, api.workshopId, { login: 'author' });
    addReading(api.db, api.workshopId, vehicleId, authorId, {
      type: 'engine_hours',
      value: 500,
      takenOn: '2026-12-01',
    });

    // A reason it doesn't need is dropped, as an in-order reading's is.
    const response = await editVehicle(vehicleId, {
      version: 1,
      mileageUnit: 'mi',
      reason: 'Bought in the US',
    });

    expect(response.statusCode).toBe(200);
    expect(vehicle.parse(response.json())).toMatchObject({
      mileageUnit: 'mi',
      lastEngineHours: { value: 500 },
      hasMileageReadings: false,
    });
    expect(changesIn(auditOf(vehicleId)[0])).toEqual({ mileage_unit: ['km', 'mi'] });
  });

  it('needs readings.lower and a reason after mileage readings, which keep their unit', async () => {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    const authorId = await addUser(api.db, api.workshopId, { login: 'author' });
    addReading(api.db, api.workshopId, vehicleId, authorId, {
      value: 12_345,
      takenOn: '2026-12-01',
    });
    const owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });
    const reason = 'Instrument cluster replaced';

    const withoutPermission = await editVehicle(vehicleId, {
      version: 1,
      mileageUnit: 'mi',
      reason,
    });
    const withoutReason = await editVehicle(vehicleId, { version: 1, mileageUnit: 'mi' }, owner);
    const blankReason = await editVehicle(
      vehicleId,
      { version: 1, mileageUnit: 'mi', reason: `  ${ZERO_WIDTH_SPACE} ` },
      owner,
    );
    const changed = await editVehicle(vehicleId, { version: 1, mileageUnit: 'mi', reason }, owner);

    expect([withoutPermission.statusCode, errorCode(withoutPermission)]).toEqual([
      403,
      'FORBIDDEN',
    ]);
    expect([withoutReason.statusCode, errorCode(withoutReason)]).toEqual([422, 'REASON_REQUIRED']);
    expect([blankReason.statusCode, errorCode(blankReason)]).toEqual([422, 'REASON_REQUIRED']);
    expect(changed.statusCode).toBe(200);
    // The newest mileage is in the current unit: the new unit's history is empty.
    expect(vehicle.parse(changed.json())).toMatchObject({
      mileageUnit: 'mi',
      lastMileage: null,
      hasMileageReadings: true,
    });
    expect((await historyOf(vehicleId)).map(({ unit }) => unit)).toEqual(['km']);
    expect(changesIn(auditOf(vehicleId)[0])).toEqual({
      mileage_unit: ['km', 'mi'],
      reason: [null, reason],
    });

    // The new unit starts a history of its own, so a mileage lower than the km one is in order.
    const inMiles = await addReadingTo(vehicleId, {
      type: 'mileage',
      value: 100,
      takenOn: '2026-12-20',
    });
    expect(inMiles.statusCode).toBe(201);
    expect(vehicleReading.parse(inMiles.json())).toMatchObject({ unit: 'mi', reason: null });
    expect((await card(vehicleId)).lastMileage).toMatchObject({ value: 100, unit: 'mi' });
  });
});

describe('archiving and restoring', () => {
  it('takes a vehicle out of the list and back, keeping its card and history', async () => {
    const created = await createdVehicle();
    api.clock.now = TEST_NOW + 1000;

    const archived = await archive(created.id, 1);
    const listed = await listVehicles();
    const history = await readingsOf(created.id);
    const restored = await restore(created.id, 2);

    expect(archived.statusCode).toBe(200);
    expect(vehicle.parse(archived.json())).toMatchObject({
      archivedAt: TEST_NOW + 1000,
      version: 2,
    });
    expect(listed.items).toEqual([]);
    expect(history.statusCode).toBe(200);
    expect(restored.statusCode).toBe(200);
    expect(vehicle.parse(restored.json())).toMatchObject({ archivedAt: null, version: 3 });
    expect(idsOf((await listVehicles()).items)).toEqual([created.id]);
    expect(auditOf(created.id).map((entry) => [entry.action, changesIn(entry)])).toEqual([
      ['vehicle.created', expect.anything()],
      ['vehicle.archived', { archived: [false, true] }],
      ['vehicle.restored', { archived: [true, false] }],
    ]);
  });

  it('answers a vehicle in that state already as it is, whatever the version', async () => {
    const created = await createdVehicle();
    await archive(created.id, 1);

    const again = await archive(created.id, 1);
    const restoredActive = await restore(addVehicle(api.db, api.workshopId, clientId), 7);

    expect(again.statusCode).toBe(200);
    expect(vehicle.parse(again.json())).toMatchObject({ archivedAt: TEST_NOW, version: 2 });
    expect(restoredActive.statusCode).toBe(200);
    expect(auditOf(created.id)).toHaveLength(2);
  });

  it('gives an old version a conflict', async () => {
    const created = await createdVehicle();
    await editVehicle(created.id, { version: 1, color: 'Red' });

    const response = await archive(created.id, 1);

    expect([response.statusCode, errorCode(response)]).toEqual([409, 'CONFLICT']);
    expect((await card(created.id)).archivedAt).toBeNull();
  });
});

describe('readings', () => {
  /** A mileage history of 10,000 km on 1 November and 12,345 km on 1 December 2026. */
  async function withHistory(): Promise<{ vehicleId: string; authorId: string }> {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    const authorId = await addUser(api.db, api.workshopId, { login: 'author' });
    addReading(api.db, api.workshopId, vehicleId, authorId, {
      value: 10_000,
      takenOn: '2026-11-01',
      createdAt: TEST_NOW - 2000,
    });
    addReading(api.db, api.workshopId, vehicleId, authorId, {
      value: 12_345,
      takenOn: '2026-12-01',
      createdAt: TEST_NOW - 1000,
    });
    return { vehicleId, authorId };
  }

  it('adds a reading that keeps the order of its history, without a reason (criterion 4)', async () => {
    const { vehicleId } = await withHistory();
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });

    const between = await addReadingTo(
      vehicleId,
      { type: 'mileage', value: 11_000, takenOn: '2026-11-15' },
      { headers: mechanic },
    );
    const equal = await addReadingTo(
      vehicleId,
      { type: 'mileage', value: 12_345, takenOn: '2026-12-05' },
      { headers: mechanic },
    );
    const hours = await addReadingTo(
      vehicleId,
      { type: 'engine_hours', value: 500, takenOn: '2026-12-05' },
      { headers: mechanic },
    );

    expect([between.statusCode, equal.statusCode, hours.statusCode]).toEqual([201, 201, 201]);
    const added = vehicleReading.parse(between.json());
    expect(added).toEqual({
      id: added.id,
      type: 'mileage',
      value: 11_000,
      unit: 'km',
      takenOn: '2026-11-15',
      reason: null,
      authorId: userId('mechanic'),
      authorName: 'mechanic',
      createdAt: TEST_NOW,
      // Entered by hand, with no work order.
      workOrderId: null,
    });
    expect(vehicleReading.parse(hours.json())).toMatchObject({ value: 500, unit: 'h' });
    expect(changesIn(auditOf(added.id)[0])).toEqual({
      vehicle_id: [null, vehicleId],
      type: [null, 'mileage'],
      value: [null, 11_000],
      unit: [null, 'km'],
      taken_on: [null, '2026-11-15'],
      has_reason: [null, false],
    });
    expect(await card(vehicleId)).toMatchObject({
      lastMileage: { value: 12_345, takenOn: '2026-12-05' },
      lastEngineHours: { value: 500 },
    });
  });

  it('needs readings.lower and a reason for a reading out of order (criterion 5)', async () => {
    const { vehicleId } = await withHistory();
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });
    const owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });
    const lower = { type: 'mileage', value: 12_000, takenOn: '2026-12-30' };
    const higher = { type: 'mileage', value: 13_000, takenOn: '2026-11-20' };

    const answers = await Promise.all([
      addReadingTo(vehicleId, lower, { headers: mechanic }),
      addReadingTo(vehicleId, higher, { headers: mechanic }),
      addReadingTo(vehicleId, lower, { headers: owner }),
      addReadingTo(vehicleId, { ...lower, reason: '   ' }, { headers: owner }),
    ]);
    const withReason = await addReadingTo(
      vehicleId,
      { ...lower, reason: 'Odometer replaced' },
      { headers: owner },
    );

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual([
      [403, 'FORBIDDEN'],
      [403, 'FORBIDDEN'],
      [422, 'REASON_REQUIRED'],
      [422, 'REASON_REQUIRED'],
    ]);
    expect(withReason.statusCode).toBe(201);
    const saved = vehicleReading.parse(withReason.json());
    expect(saved).toMatchObject({ value: 12_000, reason: 'Odometer replaced' });
    expect(changesIn(auditOf(saved.id)[0])).toMatchObject({ has_reason: [null, true] });
    expect(count('vehicle_readings')).toBe(3);
  });

  it('saves a reading higher than the one after it, with readings.lower and a reason (criterion 5)', async () => {
    const { vehicleId } = await withHistory();
    const owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });
    const reason = 'Copied late from the service book';

    // Between 10,000 km on 1 November and 12,345 km on 1 December, but higher than both.
    const response = await addReadingTo(
      vehicleId,
      { type: 'mileage', value: 13_000, takenOn: '2026-11-20', reason },
      { headers: owner },
    );

    expect(response.statusCode).toBe(201);
    const saved = vehicleReading.parse(response.json());
    expect(saved).toMatchObject({ value: 13_000, takenOn: '2026-11-20', reason });
    expect((await historyOf(vehicleId)).find(({ id }) => id === saved.id)?.reason).toBe(reason);
    expect(changesIn(auditOf(saved.id)[0])).toMatchObject({ has_reason: [null, true] });
  });

  it('takes the reading entered last on a date as the one before a new reading of that date', async () => {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    const authorId = await addUser(api.db, api.workshopId, { login: 'author' });
    addReading(api.db, api.workshopId, vehicleId, authorId, {
      value: 12_000,
      takenOn: '2026-12-01',
      createdAt: TEST_NOW - 2000,
    });
    addReading(api.db, api.workshopId, vehicleId, authorId, {
      value: 11_500,
      takenOn: '2026-12-01',
      reason: 'Corrected a typo',
      createdAt: TEST_NOW - 1000,
    });
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });

    // Lower than the one entered first, but no lower than the one entered last.
    const response = await addReadingTo(
      vehicleId,
      { type: 'mileage', value: 11_800, takenOn: '2026-12-01' },
      { headers: mechanic },
    );

    expect(response.statusCode).toBe(201);
  });

  it('takes the reading entered first on a later date as the one after, a mistyped one too', async () => {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    const authorId = await addUser(api.db, api.workshopId, { login: 'author' });
    // 1,200 km typed for 12,000 km, then the right value entered the same day: readings aren't
    // corrected, so both stay in the history.
    addReading(api.db, api.workshopId, vehicleId, authorId, {
      value: 1_200,
      takenOn: '2026-12-01',
      createdAt: TEST_NOW - 2000,
    });
    addReading(api.db, api.workshopId, vehicleId, authorId, {
      value: 12_000,
      takenOn: '2026-12-01',
      createdAt: TEST_NOW - 1000,
    });
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });
    const owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });
    const older = { type: 'mileage', value: 11_000, takenOn: '2026-11-20' };

    // Lower than 12,000 km, but higher than 1,200 km, the one entered first on 1 December.
    const refused = await addReadingTo(vehicleId, older, { headers: mechanic });
    const saved = await addReadingTo(
      vehicleId,
      { ...older, reason: 'The 1,200 km of 1 December is a typo' },
      { headers: owner },
    );

    expect([refused.statusCode, errorCode(refused)]).toEqual([403, 'FORBIDDEN']);
    expect(saved.statusCode).toBe(201);
  });

  it('places a new reading after those of its date entered before it, even if the clock stepped back', async () => {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    const authorId = await addUser(api.db, api.workshopId, { login: 'author' });
    // Entered an hour later than the server's time now: its clock has stepped back since.
    const enteredLater = addReading(api.db, api.workshopId, vehicleId, authorId, {
      value: 10_000,
      takenOn: '2026-12-30',
      createdAt: TEST_NOW + 3_600_000,
    });
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });
    const reading = (value: number) =>
      addReadingTo(
        vehicleId,
        { type: 'mileage', value, takenOn: '2026-12-30' },
        { headers: mechanic },
      );

    // A new reading of that date comes before it in the history, so it is the reading after.
    const higher = await reading(10_500);
    const lower = await reading(9_500);

    expect([higher.statusCode, errorCode(higher)]).toEqual([403, 'FORBIDDEN']);
    expect(lower.statusCode).toBe(201);
    expect((await historyOf(vehicleId)).map(({ value }) => value)).toEqual([10_000, 9_500]);
    expect((await card(vehicleId)).lastMileage?.id).toBe(enteredLater);
  });

  it("refuses a date after today in the workshop's time zone, and no date at all (criterion 6)", async () => {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    // 22:00 UTC on 30 December is 01:00 on 31 December in Moscow, the workshop's zone.
    api.clock.now = Date.UTC(2026, 11, 30, 22);
    const reading = (takenOn: string) =>
      addReadingTo(vehicleId, { type: 'engine_hours', value: 10, takenOn });

    const today = await reading('2026-12-31');
    const tomorrow = await reading('2027-01-01');
    const notDates = await Promise.all(['2026-02-29', '2026-02-30', '2026-13-01'].map(reading));
    const leapDay = await reading('2024-02-29');

    expect(today.statusCode).toBe(201);
    expect([tomorrow.statusCode, errorCode(tomorrow)]).toEqual([422, 'READING_DATE_IN_FUTURE']);
    expect(notDates.map((response) => [response.statusCode, errorCode(response)])).toEqual([
      [400, 'VALIDATION_FAILED'],
      [400, 'VALIDATION_FAILED'],
      [400, 'VALIDATION_FAILED'],
    ]);
    expect(leapDay.statusCode).toBe(201);
  });

  it('refuses a date before 1900 as no date, and keeps nothing for its Idempotency-Key', async () => {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    const key = newKey();
    const reading = (takenOn: string) =>
      addReadingTo(vehicleId, { type: 'mileage', value: 100, takenOn }, { key });

    const tooEarly = await Promise.all(['1899-12-31', '0001-01-01'].map(reading));
    const earliest = await reading('1900-01-01');

    expect(tooEarly.map((response) => [response.statusCode, errorCode(response)])).toEqual([
      [400, 'VALIDATION_FAILED'],
      [400, 'VALIDATION_FAILED'],
    ]);
    // The key was still free for the date put right.
    expect(earliest.statusCode).toBe(201);
    expect(count('operations')).toBe(1);
  });

  it('refuses a reading for an archived vehicle, and keeps the history as it is (criterion 6)', async () => {
    const { vehicleId } = await withHistory();
    const archived = addVehicle(api.db, api.workshopId, clientId, { archivedAt: TEST_NOW });

    const response = await addReadingTo(archived, {
      type: 'mileage',
      value: 1,
      takenOn: '2026-12-01',
    });

    expect([response.statusCode, errorCode(response)]).toEqual([422, 'VEHICLE_ARCHIVED']);
    expect(() => api.db.prepare('UPDATE vehicle_readings SET value = 0').run()).toThrow(
      /append-only/,
    );
    expect(() => api.db.prepare('DELETE FROM vehicle_readings').run()).toThrow(/append-only/);
    expect((await historyOf(vehicleId)).map(({ value }) => value)).toEqual([12_345, 10_000]);
  });

  it('posts a reading once per Idempotency-Key (criterion 7)', async () => {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    const otherVehicle = addVehicle(api.db, api.workshopId, clientId);
    const key = newKey();
    const body = { type: 'mileage', value: 5_000, takenOn: '2026-12-01' };

    const first = await addReadingTo(vehicleId, body, { key });
    const retry = await addReadingTo(vehicleId, body, { key });
    const forAnother = await addReadingTo(otherVehicle, body, { key });

    expect([first.statusCode, retry.statusCode]).toEqual([201, 201]);
    expect(retry.json()).toEqual(first.json());
    expect(await historyOf(vehicleId)).toHaveLength(1);
    expect([forAnother.statusCode, errorCode(forAnother)]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
  });

  it("takes the vehicle's mileage unit for mileage", async () => {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId, { mileageUnit: 'mi' });

    const response = await addReadingTo(vehicleId, {
      type: 'mileage',
      value: 3_000,
      takenOn: '2026-12-01',
    });

    expect(vehicleReading.parse(response.json()).unit).toBe('mi');
  });

  it('lists every reading newest first, by date and then by entry, each with its unit and author', async () => {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    const authorId = await addUser(api.db, api.workshopId, { login: 'author' });
    const reading = (takenOn: string, createdAt: number, more: object = {}) =>
      addReading(api.db, api.workshopId, vehicleId, authorId, {
        value: 100,
        takenOn,
        createdAt,
        ...more,
      });
    const november = reading('2026-11-01', TEST_NOW - 3000);
    const hours = reading('2026-12-01', TEST_NOW - 2000, { type: 'engine_hours' });
    const december = reading('2026-12-01', TEST_NOW - 1000);
    const inMiles = reading('2026-10-01', TEST_NOW, { unit: 'mi' });

    const history = await historyOf(vehicleId);

    expect(history.map(({ id, unit }) => [id, unit])).toEqual([
      [december, 'km'],
      [hours, 'h'],
      [november, 'km'],
      [inMiles, 'mi'],
    ]);
    expect(new Set(history.map(({ authorName }) => authorName))).toEqual(new Set(['author']));
  });

  it('name the work order a reading was entered with, and none for one entered by hand', async () => {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    const authorId = await addUser(api.db, api.workshopId, { login: 'author' });
    const workOrderId = addWorkOrder(api.db, api.workshopId, {
      clientId,
      vehicleId,
      createdBy: authorId,
    });
    const byHand = addReading(api.db, api.workshopId, vehicleId, authorId, {
      value: 100,
      takenOn: '2026-11-01',
    });
    const withOrder = addReading(api.db, api.workshopId, vehicleId, authorId, {
      value: 200,
      takenOn: '2026-12-01',
      workOrderId,
    });

    const history = await historyOf(vehicleId);

    expect(history.map(({ id, workOrderId }) => [id, workOrderId])).toEqual([
      [withOrder, workOrderId],
      [byHand, null],
    ]);
    expect((await card(vehicleId)).lastMileage).toMatchObject({ id: withOrder, workOrderId });
  });

  it('answer NOT_IMPLEMENTED for a reading with a work order until #162, and store nothing', async () => {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);

    const response = await addReadingTo(vehicleId, {
      type: 'mileage',
      value: 100,
      takenOn: '2026-12-01',
      workOrderId: 'an-order',
    });

    expect(response.statusCode).toBe(501);
    expect(errorCode(response)).toBe('NOT_IMPLEMENTED');
    expect(await historyOf(vehicleId)).toEqual([]);
  });
});

describe('permissions (criterion 12)', () => {
  it('refuses a user without vehicles.read the list, a card, its readings and the duplicate check', async () => {
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    const headers = await signedInAs(api, {
      login: 'no-vehicles',
      permissions: ['scan.resolve', 'clients.read'],
    });

    const answers = await Promise.all([
      api.app.inject({ method: 'GET', url: '/api/v1/vehicles', headers }),
      getVehicle(vehicleId, headers),
      readingsOf(vehicleId, headers),
      findDuplicates({ vin: VIN }, headers),
    ]);

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual([
      [403, 'FORBIDDEN'],
      [403, 'FORBIDDEN'],
      [403, 'FORBIDDEN'],
      [403, 'FORBIDDEN'],
    ]);
  });
});

describe('another workshop (criterion 11)', () => {
  it("never shows another workshop's vehicle, on any route, in a list or among duplicates", async () => {
    const otherWorkshop = addWorkshop(api.db, 'Other workshop');
    const theirs = addVehicle(api.db, otherWorkshop, addClient(api.db, otherWorkshop), {
      vin: VIN,
    });
    const archivedTheirs = addVehicle(api.db, otherWorkshop, addClient(api.db, otherWorkshop), {
      archivedAt: TEST_NOW,
    });
    const owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });
    const reading = { type: 'mileage', value: 1, takenOn: '2026-12-01' };

    const answers = await Promise.all([
      getVehicle(theirs, owner),
      editVehicle(theirs, { version: 1, color: 'Red' }, owner),
      archive(theirs, 1, owner),
      restore(archivedTheirs, 1, owner),
      readingsOf(theirs, owner),
      addReadingTo(theirs, reading, { headers: owner }),
    ]);

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual(
      Array.from({ length: 6 }, () => [404, 'NOT_FOUND']),
    );
    expect((await listVehicles({}, owner)).items).toEqual([]);
    expect((await listVehicles({ archived: 'true' }, owner)).items).toEqual([]);
    expect((await listVehicles({ query: 'xm000001' }, owner)).items).toEqual([]);
    const duplicates = await findDuplicates({ vin: VIN }, owner);
    expect(vehicleDuplicates.parse(duplicates.json()).matches).toEqual([]);
    expect(count('vehicle_readings')).toBe(0);
  });
});
