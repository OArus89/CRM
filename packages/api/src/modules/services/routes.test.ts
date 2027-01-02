// The acceptance criteria of docs/modules/services.md, 1 to 14 and 16, through the routes.
// Criterion 15 is the web client's; the second half of criterion 7, a work order line that keeps
// the price it copied, waits for work orders.
import {
  errorResponse,
  service,
  serviceCategories,
  servicePage,
  session,
  type Service,
  type ServicePage,
} from '@motoservice/contracts';
import { ormOf, schema } from '@motoservice/db';
import { SERVICE_PRICE_MAX } from '@motoservice/domain';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeCursor } from '../../platform/paging.ts';
import {
  addService,
  addWorkshop,
  buildTestApi,
  signedInAs,
  TEST_NOW,
  type TestApi,
} from '../../testing.ts';

// Cyrillic text, escaped: code holds no Cyrillic (CLAUDE.md, Language rules).
/** "Oil change", and the same name typed in lowercase with two spaces. */
const OIL_CHANGE = '\u0417\u0430\u043c\u0435\u043d\u0430 \u043c\u0430\u0441\u043b\u0430';
const OIL_CHANGE_TYPED = '\u0437\u0430\u043c\u0435\u043d\u0430  \u043c\u0430\u0441\u043b\u0430';
/** "OIL CHANGE", in capitals. */
const OIL_CHANGE_CAPITALS = '\u0417\u0410\u041c\u0415\u041d\u0410 \u041c\u0410\u0421\u041b\u0410';
/** "Chain replacement". */
const CHAIN_REPLACEMENT = '\u0417\u0430\u043c\u0435\u043d\u0430 \u0446\u0435\u043f\u0438';
/** The category "TO", maintenance, in Cyrillic capitals, and typed in lowercase. */
const MAINTENANCE = '\u0422\u041e';
const MAINTENANCE_TYPED = '\u0442\u043e';
/** The category "Engine", and typed in lowercase. */
const ENGINE = '\u0414\u0432\u0438\u0433\u0430\u0442\u0435\u043b\u044c';
const ENGINE_TYPED = '\u0434\u0432\u0438\u0433\u0430\u0442\u0435\u043b\u044c';
/** The category "Tuning", and typed in lowercase. */
const TUNING = '\u0422\u044e\u043d\u0438\u043d\u0433';
const TUNING_TYPED = '\u0442\u044e\u043d\u0438\u043d\u0433';
/** The category "Tire fitting", capitalised, and in lowercase. */
const TIRES = '\u0428\u0438\u043d\u043e\u043c\u043e\u043d\u0442\u0430\u0436';
const TIRES_TYPED = '\u0448\u0438\u043d\u043e\u043c\u043e\u043d\u0442\u0430\u0436';
/** The category "Scooters". */
const SCOOTERS = '\u0421\u043a\u0443\u0442\u0435\u0440\u044b';
/** The searches "oil chang" (a word cut short) and "change TO". */
const SEARCH_OIL = '\u0437\u0430\u043c\u0435\u043d\u0430 \u043c\u0430\u0441\u043b';
const SEARCH_CHANGE_MAINTENANCE = '\u0437\u0430\u043c\u0435\u043d\u0430 \u0442\u043e';
/** The word "change", which both names start with. */
const CHANGE = '\u0437\u0430\u043c\u0435\u043d\u0430';

/** A zero-width space and a soft hyphen: characters that show as nothing. */
const ZERO_WIDTH_SPACE = '\u200b';
const SOFT_HYPHEN = '\u00ad';

let api: TestApi;
/** The owner, who holds every permission on services. */
let owner: Record<string, string>;

beforeEach(async () => {
  api = await buildTestApi();
  owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });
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

function code(response: { json: () => unknown }): string {
  return errorResponse.parse(response.json()).error.code;
}

function create(
  payload: Record<string, unknown>,
  { key = newKey(), headers = owner }: { key?: string; headers?: Record<string, string> } = {},
) {
  return api.app.inject({
    method: 'POST',
    url: '/api/v1/services',
    headers: { ...headers, 'idempotency-key': key },
    payload,
  });
}

/** Creates a service that must be saved, at 1 500,00 per job unless PAYLOAD says otherwise. */
async function created(payload: Record<string, unknown>): Promise<Service> {
  const response = await create({ price: 150_000, unit: 'service', ...payload });
  expect(response.statusCode).toBe(201);
  return service.parse(response.json());
}

async function list(query: Record<string, string> = {}, headers = owner): Promise<ServicePage> {
  const response = await api.app.inject({ method: 'GET', url: '/api/v1/services', query, headers });
  expect(response.statusCode).toBe(200);
  return servicePage.parse(response.json());
}

/** The ids of the services on the first page that QUERY lists. */
async function found(query: Record<string, string> = {}): Promise<string[]> {
  return (await list(query)).items.map((each) => each.id);
}

function cursorOf(page: ServicePage): string {
  if (page.nextCursor === null) throw new Error('The page is the last one');
  return page.nextCursor;
}

async function categories(headers = owner): Promise<string[]> {
  const response = await api.app.inject({
    method: 'GET',
    url: '/api/v1/services/categories',
    headers,
  });
  expect(response.statusCode).toBe(200);
  return serviceCategories.parse(response.json()).categories;
}

function getService(serviceId: string, headers = owner) {
  return api.app.inject({ method: 'GET', url: `/api/v1/services/${serviceId}`, headers });
}

async function card(serviceId: string): Promise<Service> {
  const response = await getService(serviceId);
  expect(response.statusCode).toBe(200);
  return service.parse(response.json());
}

function edit(serviceId: string, payload: Record<string, unknown>, headers = owner) {
  return api.app.inject({
    method: 'PATCH',
    url: `/api/v1/services/${serviceId}`,
    headers,
    payload,
  });
}

function archive(serviceId: string, version: number, headers = owner) {
  return api.app.inject({
    method: 'POST',
    url: `/api/v1/services/${serviceId}/archive`,
    headers,
    payload: { version },
  });
}

function restore(serviceId: string, version: number, headers = owner) {
  return api.app.inject({
    method: 'POST',
    url: `/api/v1/services/${serviceId}/restore`,
    headers,
    payload: { version },
  });
}

function serviceCount(): number {
  return ormOf(api.db).select().from(schema.services).all().length;
}

function operations() {
  return ormOf(api.db)
    .select({ operation: schema.operations.operation, result: schema.operations.result })
    .from(schema.operations)
    .all();
}

interface AuditRow {
  readonly at: number;
  readonly action: string;
  readonly actorId: string | null;
  readonly deviceId: string | null;
  readonly entityType: string;
  readonly entityId: string;
  readonly changes: unknown;
}

/** The audit log's entries about services, oldest first, with their changes read. */
function serviceAudit(): AuditRow[] {
  return ormOf(api.db)
    .select()
    .from(schema.auditLog)
    .where(eq(schema.auditLog.entityType, 'service'))
    .orderBy(schema.auditLog.at, schema.auditLog.id)
    .all()
    .map(({ at, action, actorId, deviceId, entityType, entityId, changes }) => ({
      at,
      action,
      actorId,
      deviceId,
      entityType,
      entityId,
      changes: changes === null ? null : (JSON.parse(changes) as unknown),
    }));
}

/** The user with LOGIN, and the device they signed in on. */
function whoIs(login: string): { readonly userId: string; readonly deviceId: string } {
  const row = api.db
    .prepare<[string], { userId: string; deviceId: string }>(
      'SELECT users.id AS userId, sessions.device_id AS deviceId FROM users JOIN sessions ON sessions.user_id = users.id WHERE users.login = ?',
    )
    .get(login);
  if (row === undefined) throw new Error(`No user ${login} signed in`);
  return row;
}

function setVersion(serviceId: string, version: number): void {
  ormOf(api.db)
    .update(schema.services)
    .set({ version })
    .where(eq(schema.services.id, serviceId))
    .run();
}

/** The category SERVICE_ID has, as stored. */
function categoryOf(serviceId: string): string | null | undefined {
  return ormOf(api.db)
    .select({ category: schema.services.category })
    .from(schema.services)
    .where(eq(schema.services.id, serviceId))
    .get()?.category;
}

describe('creating a service (criterion 1)', () => {
  it('adds it to the list with its price and unit, and audits its author and values', async () => {
    const oil = await created({ name: OIL_CHANGE, category: MAINTENANCE, price: 150_000 });

    expect(oil).toEqual({
      id: expect.any(String) as string,
      name: OIL_CHANGE,
      category: MAINTENANCE,
      description: null,
      price: 150_000,
      unit: 'service',
      archivedAt: null,
      version: 1,
      createdAt: TEST_NOW,
      updatedAt: TEST_NOW,
    });
    expect((await list()).items).toEqual([oil]);
    expect(await card(oil.id)).toEqual(oil);
    const { userId, deviceId } = whoIs('owner');
    expect(serviceAudit()).toEqual([
      {
        at: TEST_NOW,
        action: 'service.created',
        actorId: userId,
        deviceId,
        entityType: 'service',
        entityId: oil.id,
        changes: {
          name: [null, OIL_CHANGE],
          category: [null, MAINTENANCE],
          price: [null, 150_000],
          unit: [null, 'service'],
        },
      },
    ]);
  });

  it('keeps the name and the category on one line without what shows as nothing, and blank texts as none', async () => {
    const chain = await created({
      name: ` Chain${ZERO_WIDTH_SPACE}  replacement\t`,
      category: `\tEngine${SOFT_HYPHEN} work `,
      description: 'Drain the oil.\nFit a new filter.',
      unit: 'hour',
    });
    // Only characters that show as nothing, and only spaces.
    const invisible = await created({
      name: 'Diagnostics',
      category: `${ZERO_WIDTH_SPACE}${SOFT_HYPHEN}`,
      description: `${SOFT_HYPHEN}\n`,
    });
    const spaces = await created({ name: 'Inspection', category: '   ', description: ' \t ' });

    // Spacing inside stays as typed: only the keys fold it.
    expect(chain).toMatchObject({
      name: 'Chain  replacement',
      category: 'Engine work',
      description: 'Drain the oil.\nFit a new filter.',
      unit: 'hour',
    });
    for (const blank of [invisible, spaces]) {
      expect(blank).toMatchObject({ category: null, description: null });
    }
    expect(ormOf(api.db).select().from(schema.services).all()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: chain.id,
          nameKey: 'chain replacement',
          categoryKey: 'engine work',
        }),
        expect.objectContaining({ id: invisible.id, category: null, categoryKey: '' }),
        expect.objectContaining({ id: spaces.id, category: null, categoryKey: '' }),
      ]),
    );
    expect(await found({ query: 'chain replacement' })).toEqual([chain.id]);
    expect(await categories()).toEqual(['Engine work']);
  });

  it('refuses a name that shows nothing, and keeps nothing for its key', async () => {
    const key = newKey();
    const blank = await create(
      { name: `${ZERO_WIDTH_SPACE}${SOFT_HYPHEN}`, price: 0, unit: 'service' },
      { key },
    );

    expect(blank.statusCode).toBe(400);
    expect(code(blank)).toBe('VALIDATION_FAILED');
    expect(serviceCount()).toBe(0);
    expect(operations()).toEqual([]);
    expect(serviceAudit()).toEqual([]);
    // The key is still unused.
    expect(
      (await create({ name: 'Diagnostics', price: 0, unit: 'service' }, { key })).statusCode,
    ).toBe(201);
  });

  it('refuses a create without an Idempotency-Key, or with a malformed one', async () => {
    const payload = { name: 'Diagnostics', price: 0, unit: 'service' };
    const withoutKey = await api.app.inject({
      method: 'POST',
      url: '/api/v1/services',
      headers: owner,
      payload,
    });
    const malformed = await create(payload, { key: 'a b' });

    for (const response of [withoutKey, malformed]) {
      expect(response.statusCode).toBe(400);
      expect(code(response)).toBe('VALIDATION_FAILED');
    }
    expect(serviceCount()).toBe(0);
  });
});

describe('the price and the unit (criterion 6)', () => {
  it('take a price of 0, agreed for each order, and the highest price', async () => {
    const agreed = await created({ name: 'Diagnostics', price: 0 });
    const highest = await created({ name: 'Rebuild', price: SERVICE_PRICE_MAX, unit: 'set' });

    expect(agreed).toMatchObject({ price: 0, unit: 'service' });
    expect(highest).toMatchObject({ price: SERVICE_PRICE_MAX, unit: 'set' });
  });

  it('refuse a price that is negative, not whole, too high or not a number, and an unknown unit', async () => {
    const valid = { name: 'Diagnostics', price: 150_000, unit: 'service' };
    const diagnostics = addService(api.db, api.workshopId, { name: 'Diagnostics' });

    for (const payload of [
      { ...valid, price: -1 },
      { ...valid, price: 1500.5 },
      { ...valid, price: SERVICE_PRICE_MAX + 1 },
      { ...valid, price: '1500' },
      { ...valid, unit: 'litre' },
    ]) {
      const { price, unit } = payload;
      for (const response of [
        await create(payload),
        await edit(diagnostics, { version: 1, price, unit }),
      ]) {
        expect(response.statusCode, JSON.stringify(payload)).toBe(400);
        expect(code(response)).toBe('VALIDATION_FAILED');
      }
    }
    expect(serviceCount()).toBe(1);
    expect(await card(diagnostics)).toMatchObject({ price: 150_000, unit: 'service', version: 1 });
  });

  it('need a name, a price and a unit, which an edit never clears', async () => {
    const diagnostics = addService(api.db, api.workshopId, { name: 'Diagnostics' });

    for (const response of [
      await create({ price: 0, unit: 'service' }),
      await create({ name: '   ', price: 0, unit: 'service' }),
      await create({ name: 'Diagnostics', unit: 'service' }),
      await create({ name: 'Diagnostics', price: 0 }),
      await edit(diagnostics, { version: 1, name: null }),
      await edit(diagnostics, { version: 1, name: ' ' }),
      await edit(diagnostics, { version: 1, name: ZERO_WIDTH_SPACE }),
      await edit(diagnostics, { version: 1, price: null }),
      await edit(diagnostics, { version: 1, unit: null }),
      await edit(diagnostics, { name: 'Diagnostics' }),
    ]) {
      expect(response.statusCode).toBe(400);
      expect(code(response)).toBe('VALIDATION_FAILED');
    }
    expect(await card(diagnostics)).toMatchObject({ name: 'Diagnostics', version: 1 });
  });
});

describe('a retried create (criterion 11)', () => {
  it('answers a retry with the same key with the service as it is now, and keeps only its id', async () => {
    const key = newKey();
    const payload = { name: OIL_CHANGE, category: MAINTENANCE, price: 150_000, unit: 'service' };
    const first = await create(payload, { key });
    expect(first.statusCode).toBe(201);
    const oil = service.parse(first.json());
    // Renamed meanwhile, so that no clash would stop a second service either.
    const renamed = { name: 'Oil change, synthetic', price: 180_000 };
    expect((await edit(oil.id, { version: 1, ...renamed })).statusCode).toBe(200);

    // The client never got the first answer, and sends the request again.
    const retry = await create(payload, { key });

    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual({ ...oil, ...renamed, version: 2 });
    expect(serviceCount()).toBe(1);
    expect(serviceAudit().map((entry) => entry.action)).toEqual([
      'service.created',
      'service.updated',
    ]);
    expect(operations()).toEqual([
      { operation: 'create_service', result: JSON.stringify({ id: oil.id }) },
    ]);
  });

  it('refuses the key of another request, or of another device', async () => {
    const key = newKey();
    const payload = { name: OIL_CHANGE, price: 150_000, unit: 'service' };
    expect((await create(payload, { key })).statusCode).toBe(201);
    const other = await signedInAs(api, { login: 'second', presets: ['owner'] });

    const anotherRequest = await create({ ...payload, price: 160_000 }, { key });
    const anotherDevice = await create(payload, { key, headers: other });

    for (const response of [anotherRequest, anotherDevice]) {
      expect(response.statusCode).toBe(422);
      expect(code(response)).toBe('IDEMPOTENCY_KEY_REUSED');
    }
    expect(serviceCount()).toBe(1);
  });
});

describe('searching (criterion 2)', () => {
  it('finds a service by each word in its name or in its category, in any case and spacing', async () => {
    const oil = addService(api.db, api.workshopId, { name: OIL_CHANGE, category: MAINTENANCE });
    const chain = addService(api.db, api.workshopId, {
      name: CHAIN_REPLACEMENT,
      category: ENGINE,
    });

    expect(await found({ query: SEARCH_OIL })).toEqual([oil]);
    expect(await found({ query: ENGINE_TYPED })).toEqual([chain]);
    expect(await found({ query: SEARCH_CHANGE_MAINTENANCE })).toEqual([oil]);
    // Both, in name order; and the words in any order, case and spacing.
    expect(await found({ query: CHANGE })).toEqual([oil, chain]);
    expect(await found({ query: ` ${MAINTENANCE}  ${CHANGE.toUpperCase()} ` })).toEqual([oil]);
    expect(await found({ query: '  ' })).toEqual([oil, chain]);
    // Neither % nor _ is a wildcard.
    expect(await found({ query: '%' })).toEqual([]);
    expect(await found({ query: '_' })).toEqual([]);
  });
});

describe('the category filter (criterion 3)', () => {
  it('lists one category, whatever its case and spacing, with a search too', async () => {
    const oil = addService(api.db, api.workshopId, { name: OIL_CHANGE, category: MAINTENANCE });
    const chain = addService(api.db, api.workshopId, {
      name: CHAIN_REPLACEMENT,
      category: ENGINE,
    });
    addService(api.db, api.workshopId, { name: 'Diagnostics' });

    expect(await found({ category: ENGINE_TYPED })).toEqual([chain]);
    expect(await found({ category: ` ${ENGINE.toUpperCase()} ` })).toEqual([chain]);
    expect(await found({ category: MAINTENANCE_TYPED, query: CHANGE })).toEqual([oil]);
    expect(await found({ category: MAINTENANCE_TYPED, query: ENGINE_TYPED })).toEqual([]);
  });

  it('refuses a blank category, or one that shows nothing: the services without one show with no filter', async () => {
    for (const category of ['  ', ZERO_WIDTH_SPACE, `${SOFT_HYPHEN} ${ZERO_WIDTH_SPACE}`]) {
      const response = await api.app.inject({
        method: 'GET',
        url: '/api/v1/services',
        query: { category },
        headers: owner,
      });
      expect(response.statusCode, JSON.stringify(category)).toBe(400);
      expect(code(response)).toBe('VALIDATION_FAILED');
    }
  });
});

describe('categories (criterion 4)', () => {
  it('are those of the active services, each once, with its spelling, in key order', async () => {
    addService(api.db, api.workshopId, { name: OIL_CHANGE, category: MAINTENANCE });
    addService(api.db, api.workshopId, { name: 'Brake check', category: MAINTENANCE });
    // In lower case, so that key order and the order of the spellings differ.
    addService(api.db, api.workshopId, { name: CHAIN_REPLACEMENT, category: ENGINE_TYPED });
    addService(api.db, api.workshopId, { name: 'Diagnostics' });
    addService(api.db, api.workshopId, {
      name: 'Exhaust',
      category: TUNING,
      archivedAt: TEST_NOW,
    });

    expect(await categories()).toEqual([ENGINE_TYPED, MAINTENANCE]);
  });

  it('give a new service the spelling of the category it joins, of an archived service too', async () => {
    addService(api.db, api.workshopId, { name: OIL_CHANGE, category: MAINTENANCE });
    addService(api.db, api.workshopId, {
      name: 'Exhaust',
      category: TUNING,
      archivedAt: TEST_NOW,
    });

    const brakes = await created({ name: 'Brake check', category: MAINTENANCE_TYPED });
    const intake = await created({ name: 'Intake', category: ` ${TUNING_TYPED.toUpperCase()}` });
    // Latin letters that look like Cyrillic ones make another key, and so another category.
    const latin = await created({ name: 'Latin', category: 'TO' });
    const fresh = await created({ name: 'Wheels', category: ` ${TIRES_TYPED}` });

    expect(brakes.category).toBe(MAINTENANCE);
    expect(intake.category).toBe(TUNING);
    expect(latin.category).toBe('TO');
    expect(fresh.category).toBe(TIRES_TYPED);
    expect(await categories()).toEqual(['TO', MAINTENANCE, TUNING, TIRES_TYPED]);
    expect(serviceAudit().map((entry) => entry.changes)).toContainEqual(
      expect.objectContaining({ category: [null, MAINTENANCE] }),
    );
  });

  it('let the only service of a category respell it', async () => {
    const only = addService(api.db, api.workshopId, { name: 'Wheels', category: TIRES_TYPED });
    addService(api.db, api.workshopId, { name: 'Balancing', category: MAINTENANCE });

    const respelled = await edit(only, { version: 1, category: TIRES });

    expect(respelled.statusCode).toBe(200);
    expect(respelled.json()).toMatchObject({ category: TIRES, version: 2 });
    expect(await categories()).toEqual([MAINTENANCE, TIRES]);
    expect(serviceAudit().map((entry) => entry.changes)).toEqual([
      { category: [TIRES_TYPED, TIRES] },
    ]);
  });

  it('keep the spelling that another service of the category shares, an archived one too', async () => {
    const wheels = addService(api.db, api.workshopId, { name: 'Wheels', category: TIRES_TYPED });
    addService(api.db, api.workshopId, { name: 'Balancing', category: TIRES_TYPED });
    const oil = addService(api.db, api.workshopId, { name: OIL_CHANGE, category: MAINTENANCE });
    addService(api.db, api.workshopId, {
      name: 'Brake check',
      category: MAINTENANCE,
      archivedAt: TEST_NOW,
    });
    api.clock.now += 60_000;

    // The edit changes nothing.
    for (const [serviceId, sent, stored] of [
      [wheels, TIRES, TIRES_TYPED],
      [oil, MAINTENANCE_TYPED, MAINTENANCE],
    ] as const) {
      const kept = await edit(serviceId, { version: 1, category: sent });
      expect(kept.statusCode).toBe(200);
      expect(kept.json()).toMatchObject({ category: stored, version: 1, updatedAt: TEST_NOW });
      expect(categoryOf(serviceId)).toBe(stored);
    }
    expect(serviceAudit()).toEqual([]);

    // With a price as well, only the price changes.
    const priced = await edit(wheels, { version: 1, category: TIRES, price: 90_000 });

    expect(priced.json()).toMatchObject({ category: TIRES_TYPED, price: 90_000, version: 2 });
    expect(serviceAudit().map((entry) => entry.changes)).toEqual([{ price: [150_000, 90_000] }]);
  });

  it('give a service moved to another category the spelling there, and leave the one it left as it was', async () => {
    const oil = addService(api.db, api.workshopId, { name: OIL_CHANGE, category: MAINTENANCE });
    const brakes = addService(api.db, api.workshopId, {
      name: 'Brake check',
      category: MAINTENANCE,
    });
    addService(api.db, api.workshopId, { name: CHAIN_REPLACEMENT, category: ENGINE });

    const moved = await edit(oil, { version: 1, category: ENGINE_TYPED });

    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toMatchObject({ category: ENGINE, version: 2 });
    expect(categoryOf(brakes)).toBe(MAINTENANCE);
    expect(await categories()).toEqual([ENGINE, MAINTENANCE]);
    expect(serviceAudit().map((entry) => entry.changes)).toEqual([
      { category: [MAINTENANCE, ENGINE] },
    ]);

    // Moving back, in another spelling, takes the spelling of the service still there; and
    // moving the last one out leaves the category's spelling to whoever comes next.
    const back = await edit(oil, { version: 2, category: MAINTENANCE_TYPED });
    expect(back.json()).toMatchObject({ category: MAINTENANCE, version: 3 });
    expect((await edit(brakes, { version: 1, category: null })).statusCode).toBe(200);
    expect((await edit(oil, { version: 3, category: '' })).statusCode).toBe(200);
    expect(await categories()).toEqual([ENGINE]);
    expect((await created({ name: 'Valves', category: MAINTENANCE_TYPED })).category).toBe(
      MAINTENANCE_TYPED,
    );
  });
});

describe('uniqueness (criterion 5)', () => {
  it('refuses an active name in its category, whatever its case and spacing, and saves it with the same key once the first is renamed', async () => {
    const oil = addService(api.db, api.workshopId, { name: OIL_CHANGE, category: MAINTENANCE });
    const key = newKey();
    const payload = { name: OIL_CHANGE_TYPED, category: MAINTENANCE, price: 0, unit: 'service' };

    const refused = await create(payload, { key });

    expect(refused.statusCode).toBe(409);
    expect(code(refused)).toBe('SERVICE_NAME_TAKEN');
    expect(serviceCount()).toBe(1);
    expect(serviceAudit()).toEqual([]);
    expect(operations()).toEqual([]);

    expect((await edit(oil, { version: 1, name: 'Oil change, synthetic' })).statusCode).toBe(200);
    const saved = await create(payload, { key });

    expect(saved.statusCode).toBe(201);
    expect(saved.json()).toMatchObject({ name: OIL_CHANGE_TYPED, category: MAINTENANCE });
    expect(serviceCount()).toBe(2);
  });

  it('takes the name in another category, and refuses a move or a rename into the clash', async () => {
    addService(api.db, api.workshopId, { name: OIL_CHANGE, category: MAINTENANCE });
    const brakes = addService(api.db, api.workshopId, {
      name: 'Brake check',
      category: MAINTENANCE,
    });

    const scooters = await created({ name: OIL_CHANGE_TYPED, category: SCOOTERS });
    const moved = await edit(scooters.id, { version: 1, category: MAINTENANCE_TYPED });
    const renamed = await edit(brakes, { version: 1, name: OIL_CHANGE_CAPITALS });

    for (const response of [moved, renamed]) {
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('SERVICE_NAME_TAKEN');
    }
    expect(await card(scooters.id)).toMatchObject({ category: SCOOTERS, version: 1 });
    expect(await card(brakes)).toMatchObject({ name: 'Brake check', version: 1 });
    expect(serviceAudit().map((entry) => entry.action)).toEqual(['service.created']);
    // A name of no category clashes only with the same name of no category.
    expect((await created({ name: OIL_CHANGE })).category).toBeNull();
    expect(code(await create({ name: OIL_CHANGE_TYPED, price: 0, unit: 'service' }))).toBe(
      'SERVICE_NAME_TAKEN',
    );
  });

  it('never counts an archived service, and refuses to restore one into a clash', async () => {
    const oil = addService(api.db, api.workshopId, { name: OIL_CHANGE, category: MAINTENANCE });
    expect((await archive(oil, 1)).statusCode).toBe(200);

    const again = await created({ name: OIL_CHANGE, category: MAINTENANCE });
    const restored = await restore(oil, 2);

    expect(again.category).toBe(MAINTENANCE);
    expect(restored.statusCode).toBe(409);
    expect(code(restored)).toBe('SERVICE_NAME_TAKEN');
    expect(await card(oil)).toMatchObject({ archivedAt: TEST_NOW, version: 2 });
    expect(serviceAudit().map((entry) => entry.action)).toEqual([
      'service.archived',
      'service.created',
    ]);
  });

  it('answers a clash that the check missed with SERVICE_NAME_TAKEN, from the unique index, and saves nothing', async () => {
    const brakes = addService(api.db, api.workshopId, { name: 'Brake check' });
    const archived = addService(api.db, api.workshopId, {
      name: 'Racing',
      archivedAt: TEST_NOW,
    });
    // Triggers stand in for a write that the check can't see: each saves an active service with
    // the name and category of the row being saved, just before it is.
    const clash = (id: string) =>
      `INSERT INTO services (id, workshop_id, name, name_key, category_key, price, unit, created_at, updated_at) VALUES ('${id}-' || NEW.id, NEW.workshop_id, 'RACING', NEW.name_key, NEW.category_key, 0, 'service', 0, 0)`;
    api.db.exec(`
      CREATE TEMP TRIGGER clash_on_create BEFORE INSERT ON main.services
      WHEN NEW.name = 'Racing' BEGIN ${clash('created')}; END;
      CREATE TEMP TRIGGER clash_on_rename BEFORE UPDATE OF name ON main.services
      WHEN NEW.name = 'Racing' AND OLD.name <> 'Racing' BEGIN ${clash('renamed')}; END;
      CREATE TEMP TRIGGER clash_on_restore BEFORE UPDATE OF archived_at ON main.services
      WHEN OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL BEGIN ${clash('restored')}; END;
    `);
    const key = newKey();
    const payload = { name: 'Racing', price: 0, unit: 'service' };

    for (const response of [
      await create(payload, { key }),
      await edit(brakes, { version: 1, name: 'Racing' }),
      await restore(archived, 1),
    ]) {
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('SERVICE_NAME_TAKEN');
    }
    expect(serviceCount()).toBe(2);
    expect(serviceAudit()).toEqual([]);
    expect(operations()).toEqual([]);
    expect(await card(brakes)).toMatchObject({ name: 'Brake check', version: 1 });
    expect(await card(archived)).toMatchObject({ archivedAt: TEST_NOW, version: 1 });

    // Nothing was kept for the key either.
    api.db.exec('DROP TRIGGER temp.clash_on_create');
    expect((await create(payload, { key })).statusCode).toBe(201);
  });
});

describe('editing a service', () => {
  it('changes the fields sent, keeps the others, and audits each change with both values (criterion 7)', async () => {
    const oil = addService(api.db, api.workshopId, {
      name: OIL_CHANGE,
      category: MAINTENANCE,
      description: 'Engine oil and filter',
      price: 150_000,
    });
    api.clock.now += 60_000;

    const priced = await edit(oil, { version: 1, price: 180_000 });

    expect(priced.statusCode).toBe(200);
    expect(priced.json()).toEqual({
      id: oil,
      name: OIL_CHANGE,
      category: MAINTENANCE,
      description: 'Engine oil and filter',
      price: 180_000,
      unit: 'service',
      archivedAt: null,
      version: 2,
      createdAt: TEST_NOW,
      updatedAt: api.clock.now,
    });
    const { userId, deviceId } = whoIs('owner');
    expect(serviceAudit()).toEqual([
      {
        at: api.clock.now,
        action: 'service.updated',
        actorId: userId,
        deviceId,
        entityType: 'service',
        entityId: oil,
        changes: { price: [150_000, 180_000] },
      },
    ]);

    const rest = await edit(oil, {
      version: 2,
      name: CHAIN_REPLACEMENT,
      category: null,
      description: '  ',
      unit: 'hour',
    });

    expect(rest.json()).toMatchObject({
      name: CHAIN_REPLACEMENT,
      category: null,
      description: null,
      price: 180_000,
      unit: 'hour',
      version: 3,
    });
    expect(serviceAudit().at(-1)?.changes).toEqual({
      name: [OIL_CHANGE, CHAIN_REPLACEMENT],
      category: [MAINTENANCE, null],
      description: ['Engine oil and filter', null],
      unit: ['service', 'hour'],
    });
    expect(await found({ query: SEARCH_OIL })).toEqual([]);
    expect(await found({ query: CHANGE })).toEqual([oil]);

    // A price of 0 is a price, not a field left out.
    const free = await edit(oil, { version: 3, price: 0 });

    expect(free.json()).toMatchObject({ price: 0, version: 4 });
    expect(serviceAudit().at(-1)?.changes).toEqual({ price: [180_000, 0] });
  });

  it('changes nothing for an edit that sends each field as the service stores it (criterion 8)', async () => {
    const oil = addService(api.db, api.workshopId, {
      name: OIL_CHANGE,
      category: MAINTENANCE,
      price: 150_000,
    });
    addService(api.db, api.workshopId, { name: 'Brake check', category: MAINTENANCE });
    api.clock.now += 60_000;
    // The name is kept without the spaces around it, a zero-width space and a tab, and the
    // category keeps the spelling another service shares.
    const [first, second] = OIL_CHANGE.split(' ');
    const asStored = {
      name: `  ${first ?? ''}${ZERO_WIDTH_SPACE} ${second ?? ''}\t`,
      category: MAINTENANCE_TYPED,
      description: ` ${SOFT_HYPHEN} `,
      price: 150_000,
      unit: 'service',
    };

    const unchanged = await edit(oil, { version: 1, ...asStored });

    expect(unchanged.statusCode).toBe(200);
    expect(unchanged.json()).toMatchObject({
      name: OIL_CHANGE,
      category: MAINTENANCE,
      description: null,
      version: 1,
      updatedAt: TEST_NOW,
    });
    expect(serviceAudit()).toEqual([]);

    // Its version must still match.
    const late = await edit(oil, { version: 0, ...asStored });
    expect(late.statusCode).toBe(409);
    expect(code(late)).toBe('CONFLICT');
  });

  it('changes the name for another case, or for other spacing inside it, as the server stores it (criterion 8)', async () => {
    const oil = addService(api.db, api.workshopId, { name: OIL_CHANGE, category: MAINTENANCE });
    // Two spaces between the words, and then the same in capitals.
    const spaced = OIL_CHANGE.replace(' ', '  ');
    const capitals = spaced.toUpperCase();

    const respaced = await edit(oil, { version: 1, name: spaced });
    const recased = await edit(oil, { version: 2, name: capitals });

    expect(respaced.json()).toMatchObject({ name: spaced, version: 2 });
    expect(recased.json()).toMatchObject({ name: capitals, version: 3 });
    expect(serviceAudit().map((entry) => entry.changes)).toEqual([
      { name: [OIL_CHANGE, spaced] },
      { name: [spaced, capitals] },
    ]);
    // Its key is the same all along: a rename within it never clashes with the service itself.
    expect(await found({ query: OIL_CHANGE_TYPED })).toEqual([oil]);
  });

  it('answers a version read before another change with CONFLICT, which keeps that change (criterion 10)', async () => {
    const oil = addService(api.db, api.workshopId, { name: OIL_CHANGE, price: 150_000 });
    setVersion(oil, 3);
    const second = await signedInAs(api, { login: 'second', presets: ['owner'] });

    const first = await edit(oil, { version: 3, price: 160_000 });
    const late = await edit(oil, { version: 3, price: 170_000 }, second);

    expect(first.statusCode).toBe(200);
    expect(late.statusCode).toBe(409);
    expect(code(late)).toBe('CONFLICT');
    expect(await card(oil)).toMatchObject({ price: 160_000, version: 4 });
    expect(serviceAudit()).toHaveLength(1);
  });

  it('clears the category and the description with null, a blank string, or one that shows nothing', async () => {
    for (const blank of [null, '', '   ', `${ZERO_WIDTH_SPACE}${SOFT_HYPHEN}`]) {
      const serviceId = addService(api.db, api.workshopId, {
        category: MAINTENANCE,
        description: 'Engine oil and filter',
      });

      const response = await edit(serviceId, { version: 1, category: blank, description: blank });

      expect(response.statusCode, JSON.stringify(blank)).toBe(200);
      expect(response.json()).toMatchObject({ category: null, description: null, version: 2 });
      expect(
        ormOf(api.db).select().from(schema.services).where(eq(schema.services.id, serviceId)).get(),
      ).toMatchObject({ category: null, categoryKey: '', description: null });
      expect(serviceAudit().at(-1)?.changes).toEqual({
        category: [MAINTENANCE, null],
        description: ['Engine oil and filter', null],
      });
    }
    expect(await categories()).toEqual([]);
  });

  it('refuses an archived service whatever the version, and an unknown one (criterion 9)', async () => {
    const oil = addService(api.db, api.workshopId, { name: OIL_CHANGE, archivedAt: TEST_NOW });

    for (const version of [1, 0]) {
      const response = await edit(oil, { version, price: 0 });
      expect(response.statusCode).toBe(422);
      expect(code(response)).toBe('SERVICE_ARCHIVED');
    }
    const unknown = await edit('00000000-0000-7000-8000-000000000000', { version: 1, price: 0 });
    expect(unknown.statusCode).toBe(404);
    expect(code(unknown)).toBe('NOT_FOUND');
    expect(await card(oil)).toMatchObject({ price: 150_000, version: 1 });
  });
});

describe('archiving and restoring (criterion 9)', () => {
  it('takes a service out of the list, search and categories into the archive, and back', async () => {
    const exhaust = addService(api.db, api.workshopId, { name: 'Exhaust', category: TUNING });
    const oil = addService(api.db, api.workshopId, { name: OIL_CHANGE, category: MAINTENANCE });
    api.clock.now += 60_000;

    const archived = await archive(exhaust, 1);

    expect(archived.statusCode).toBe(200);
    expect(archived.json()).toMatchObject({
      id: exhaust,
      category: TUNING,
      archivedAt: api.clock.now,
      version: 2,
      updatedAt: api.clock.now,
    });
    expect(await found()).toEqual([oil]);
    expect(await found({ query: 'exhaust' })).toEqual([]);
    expect(await found({ category: TUNING_TYPED })).toEqual([]);
    expect(await categories()).toEqual([MAINTENANCE]);
    expect(await found({ archived: 'true' })).toEqual([exhaust]);
    expect(await found({ archived: 'true', query: TUNING_TYPED })).toEqual([exhaust]);
    expect(await card(exhaust)).toEqual(archived.json());
    expect(code(await edit(exhaust, { version: 2, price: 0 }))).toBe('SERVICE_ARCHIVED');

    const restored = await restore(exhaust, 2);

    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toMatchObject({ archivedAt: null, version: 3 });
    expect(await found({ query: 'exhaust' })).toEqual([exhaust]);
    expect(await categories()).toEqual([MAINTENANCE, TUNING]);
    const { userId, deviceId } = whoIs('owner');
    const entry = { at: api.clock.now, actorId: userId, deviceId, entityType: 'service' };
    expect(serviceAudit()).toEqual([
      {
        ...entry,
        action: 'service.archived',
        entityId: exhaust,
        changes: { archived: [false, true] },
      },
      {
        ...entry,
        action: 'service.restored',
        entityId: exhaust,
        changes: { archived: [true, false] },
      },
    ]);
  });

  it('answers a retry with the service as it is, whatever the version', async () => {
    const oil = addService(api.db, api.workshopId, { name: OIL_CHANGE });
    const chain = addService(api.db, api.workshopId, { name: CHAIN_REPLACEMENT });
    const first = await archive(oil, 1);
    api.clock.now += 60_000;

    const retry = await archive(oil, 1);
    const active = await restore(chain, 7);

    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toEqual(first.json());
    expect(active.statusCode).toBe(200);
    expect(active.json()).toMatchObject({ id: chain, archivedAt: null, version: 1 });
    expect(serviceAudit().map((entry) => entry.action)).toEqual(['service.archived']);
  });

  it('answers a version read before another change with CONFLICT', async () => {
    const oil = addService(api.db, api.workshopId, { name: OIL_CHANGE });
    const chain = addService(api.db, api.workshopId, {
      name: CHAIN_REPLACEMENT,
      archivedAt: TEST_NOW,
    });
    setVersion(oil, 2);
    setVersion(chain, 2);

    for (const response of [await archive(oil, 1), await restore(chain, 1)]) {
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('CONFLICT');
    }
    expect(await found()).toEqual([oil]);
    expect(serviceAudit()).toEqual([]);
  });
});

describe('paging (criterion 12)', () => {
  it('reads 120 services 50 at a time, each once, in name order', async () => {
    // Forty names, each in three categories, so that pages part between services of one name;
    // in both cases, so that the order of the names themselves differs from the order of their keys.
    for (const [category, word] of [
      ['Scooters', 'service'],
      ['Motorcycles', 'Service'],
      ['ATVs', 'SERVICE'],
    ] as const) {
      for (let index = 39; index >= 0; index -= 1) {
        addService(api.db, api.workshopId, {
          name: `${word} ${String(index).padStart(2, '0')}`,
          category,
        });
      }
    }
    const inOrder = ormOf(api.db)
      .select({ id: schema.services.id, nameKey: schema.services.nameKey })
      .from(schema.services)
      .all()
      .sort((a, b) => compare(a.nameKey, b.nameKey) || compare(a.id, b.id))
      .map((row) => row.id);

    const first = await list({ limit: '50' });
    const second = await list({ limit: '50', cursor: cursorOf(first) });
    const third = await list({ limit: '50', cursor: cursorOf(second) });

    expect([first.items.length, second.items.length, third.items.length]).toEqual([50, 50, 20]);
    expect(third.nextCursor).toBeNull();
    expect([...first.items, ...second.items, ...third.items].map((each) => each.id)).toEqual(
      inOrder,
    );
    expect((await list()).items).toEqual(first.items);
  });

  it('refuses a cursor sent with another query, category or archive filter', async () => {
    for (let index = 0; index < 3; index += 1) {
      addService(api.db, api.workshopId, { name: `Service ${index}`, category: 'Scooters' });
    }
    const first = await list({ limit: '1', query: 'service', category: 'scooters' });
    const cursor = cursorOf(first);
    const last = { key: 'service 0', id: first.items[0]?.id ?? '' };
    // It is bound to the list's name, the search and the category as their keys fold them.
    expect(
      encodeCursor(last, {
        list: 'services',
        query: 'service',
        category: 'scooters',
        archived: false,
      }),
    ).toBe(cursor);

    const others: Record<string, string>[] = [
      { cursor },
      { cursor, category: 'scooters' },
      { cursor, query: 'service' },
      { cursor, query: 'service 1', category: 'scooters' },
      { cursor, query: 'service', category: 'atvs' },
      { cursor, query: 'service', category: 'scooters', archived: 'true' },
      { cursor: 'not a cursor', query: 'service', category: 'scooters' },
      // Another list's cursor, made for the same search.
      {
        cursor: encodeCursor(last, { list: 'clients', query: 'service', archived: false }),
        query: 'service',
      },
    ];
    for (const query of others) {
      const response = await api.app.inject({
        method: 'GET',
        url: '/api/v1/services',
        query: { limit: '1', ...query },
        headers: owner,
      });
      expect(response.statusCode, JSON.stringify(query)).toBe(400);
      expect(code(response)).toBe('BAD_REQUEST');
    }
    // The same search and category, typed in another case and spacing, keep their cursor.
    expect(
      (await list({ limit: '1', query: '  SERVICE ', category: ' Scooters', cursor })).items,
    ).toEqual((await list({ limit: '1', query: 'service', category: 'scooters', cursor })).items);
  });
});

describe('a service', () => {
  it('is shown whether active or archived, and an unknown one is NOT_FOUND', async () => {
    const archived = addService(api.db, api.workshopId, {
      name: OIL_CHANGE,
      archivedAt: TEST_NOW,
    });

    expect(await card(archived)).toMatchObject({ id: archived, archivedAt: TEST_NOW });
    const unknown = await getService('00000000-0000-7000-8000-000000000000');
    expect(unknown.statusCode).toBe(404);
    expect(code(unknown)).toBe('NOT_FOUND');
  });
});

describe('permissions (criterion 13)', () => {
  it('keep a user without services.read from the list, the categories and a service, and one without services.edit from a change', async () => {
    const oil = addService(api.db, api.workshopId, { name: OIL_CHANGE, category: MAINTENANCE });
    // The seller holds no permission on services in R1; the mechanic reads the price list.
    const seller = await signedInAs(api, { login: 'seller', presets: ['seller'] });
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });

    for (const response of [
      await api.app.inject({ method: 'GET', url: '/api/v1/services', headers: seller }),
      await api.app.inject({ method: 'GET', url: '/api/v1/services/categories', headers: seller }),
      await getService(oil, seller),
      await edit(oil, { version: 1, price: 0 }, mechanic),
      await create({ name: 'Diagnostics', price: 0, unit: 'service' }, { headers: mechanic }),
      await archive(oil, 1, mechanic),
      await restore(oil, 1, mechanic),
    ]) {
      expect(response.statusCode).toBe(403);
      expect(code(response)).toBe('FORBIDDEN');
    }
    expect((await list({}, mechanic)).items.map((each) => each.id)).toEqual([oil]);
    expect(await categories(mechanic)).toEqual([MAINTENANCE]);
    expect((await getService(oil, mechanic)).statusCode).toBe(200);
    expect(await card(oil)).toMatchObject({ price: 150_000, version: 1 });
  });
});

describe('the currency (criterion 14)', () => {
  it("is the workshop's, in the session", async () => {
    const response = await api.app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: owner,
    });

    expect(response.statusCode).toBe(200);
    expect(session.parse(response.json()).workshop?.currency).toBe('RUB');
  });
});

describe('another workshop (criterion 16)', () => {
  it('never shows its service, on any route, in a list or among the categories, nor lets it clash or lend its spelling', async () => {
    const other = addWorkshop(api.db, 'Other workshop');
    const theirs = addService(api.db, other, { name: OIL_CHANGE, category: MAINTENANCE });
    addService(api.db, other, { name: 'Exhaust', category: TUNING, archivedAt: TEST_NOW });

    expect(await found()).toEqual([]);
    expect(await found({ query: SEARCH_OIL })).toEqual([]);
    expect(await found({ category: MAINTENANCE_TYPED })).toEqual([]);
    expect(await found({ archived: 'true' })).toEqual([]);
    expect(await categories()).toEqual([]);
    for (const response of [
      await getService(theirs),
      await edit(theirs, { version: 1, price: 0 }),
      await archive(theirs, 1),
      await restore(theirs, 1),
    ]) {
      expect(response.statusCode).toBe(404);
      expect(code(response)).toBe('NOT_FOUND');
    }
    const ours = await created({ name: OIL_CHANGE, category: MAINTENANCE_TYPED });
    const tuning = await created({ name: 'Exhaust', category: TUNING_TYPED });
    expect(ours.category).toBe(MAINTENANCE_TYPED);
    expect(tuning.category).toBe(TUNING_TYPED);
    expect(
      ormOf(api.db).select().from(schema.services).where(eq(schema.services.id, theirs)).get(),
    ).toMatchObject({ price: 150_000, category: MAINTENANCE, archivedAt: null, version: 1 });
  });
});

describe('the test factories', () => {
  it('add a service with the keys the server computes, and a name of its own unless given', () => {
    const named = addService(api.db, api.workshopId, {
      name: ' Chain\u200b  Replacement ',
      category: ' Engine ',
      price: 250_000,
      unit: 'hour',
    });
    const first = addService(api.db, api.workshopId, { category: '   ' });
    const second = addService(api.db, api.workshopId);
    const rows = ormOf(api.db).select().from(schema.services).all();

    expect(rows).toContainEqual(
      expect.objectContaining({
        id: named,
        // One line, without what shows as nothing: spacing stays as typed, and only keys fold it.
        name: 'Chain  Replacement',
        nameKey: 'chain replacement',
        category: 'Engine',
        categoryKey: 'engine',
        price: 250_000,
        unit: 'hour',
        archivedAt: null,
        version: 1,
      }),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({ id: first, category: null, categoryKey: '', unit: 'service' }),
    );
    const names = rows.filter((row) => [first, second].includes(row.id)).map((row) => row.nameKey);
    expect(new Set(names).size).toBe(2);
  });
});

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
