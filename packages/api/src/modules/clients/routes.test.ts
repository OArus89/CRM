import {
  errorResponse,
  type Client,
  type ClientDuplicates,
  type ClientPage,
} from '@motoservice/contracts';
import { ormOf, schema } from '@motoservice/db';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addClient,
  addReading,
  addUser,
  addVehicle,
  addWorkshop,
  buildTestApi,
  signedInAs,
  TEST_NOW,
  type TestApi,
} from '../../testing.ts';
import { encodeCursor } from '../../platform/paging.ts';

// Cyrillic text, escaped: code holds no Cyrillic (CLAUDE.md, Language rules).
/** "Pyotr Ivanov", with the capital and small io. */
const PYOTR_IVANOV = '\u041f\u0451\u0442\u0440 \u0418\u0432\u0430\u043d\u043e\u0432';
/** "ivanov", in lowercase. */
const IVANOV = '\u0438\u0432\u0430\u043d\u043e\u0432';
/** "petr": "pyotr" in lowercase, with ie for io. */
const PETR = '\u043f\u0435\u0442\u0440';
/** "Ivanov Pyotr": the words the other way round. */
const IVANOV_PYOTR = '\u0418\u0432\u0430\u043d\u043e\u0432 \u041f\u0451\u0442\u0440';
/** "pyotr  ivanov", in lowercase, with two spaces. */
const PYOTR_IVANOV_SPACED = '\u043f\u0451\u0442\u0440  \u0438\u0432\u0430\u043d\u043e\u0432';

const PHONE = '+7 926 123-45-67';
const SAME_PHONE = '8 (926) 123-45-67';

/** A zero-width space, as a name copied from a web page may hold. */
const ZERO_WIDTH_SPACE = '\u200b';
/** A soft hyphen, which shows as nothing too. */
const SOFT_HYPHEN = '\u00ad';

let api: TestApi;
/** A receptionist, who holds every permission on clients. */
let front: Record<string, string>;

beforeEach(async () => {
  api = await buildTestApi();
  front = await signedInAs(api, { login: 'front', presets: ['receptionist'] });
});

afterEach(async () => {
  await api.app.close();
});

let keys = 0;

/** A new Idempotency-Key. */
function newKey(): string {
  keys += 1;
  return `test-key-${keys}`;
}

function create(
  payload: Record<string, unknown>,
  { key = newKey(), headers = front }: { key?: string; headers?: Record<string, string> } = {},
) {
  return api.app.inject({
    method: 'POST',
    url: '/api/v1/clients',
    headers: { ...headers, 'idempotency-key': key },
    payload,
  });
}

/** Creates a client that must be saved, and returns it. */
async function created(payload: Record<string, unknown>): Promise<Client> {
  const response = await create(payload);
  expect(response.statusCode).toBe(201);
  return response.json<Client>();
}

async function list(query: Record<string, string> = {}, headers = front): Promise<ClientPage> {
  const response = await api.app.inject({ method: 'GET', url: '/api/v1/clients', query, headers });
  expect(response.statusCode).toBe(200);
  return response.json<ClientPage>();
}

/** The ids of the clients on the first page that QUERY lists. */
async function found(query: Record<string, string> = {}): Promise<string[]> {
  return (await list(query)).items.map((client) => client.id);
}

function cursorOf(page: ClientPage): string {
  if (page.nextCursor === null) throw new Error('The page is the last one');
  return page.nextCursor;
}

function duplicates(payload: Record<string, unknown>, headers = front) {
  return api.app.inject({
    method: 'POST',
    url: '/api/v1/clients/duplicates',
    headers,
    payload,
  });
}

async function matches(payload: Record<string, unknown>): Promise<ClientDuplicates['matches']> {
  const response = await duplicates(payload);
  expect(response.statusCode).toBe(200);
  return response.json<ClientDuplicates>().matches;
}

function card(clientId: string, headers = front) {
  return api.app.inject({ method: 'GET', url: `/api/v1/clients/${clientId}`, headers });
}

function edit(clientId: string, payload: Record<string, unknown>, headers = front) {
  return api.app.inject({
    method: 'PATCH',
    url: `/api/v1/clients/${clientId}`,
    headers,
    payload,
  });
}

function archive(clientId: string, version: number, headers = front) {
  return api.app.inject({
    method: 'POST',
    url: `/api/v1/clients/${clientId}/archive`,
    headers,
    payload: { version },
  });
}

function restore(clientId: string, version: number, headers = front) {
  return api.app.inject({
    method: 'POST',
    url: `/api/v1/clients/${clientId}/restore`,
    headers,
    payload: { version },
  });
}

function code(response: { json: () => unknown }): string {
  return errorResponse.parse(response.json()).error.code;
}

function clientCount(): number {
  return ormOf(api.db).select().from(schema.clients).all().length;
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

/** The audit log's entries about clients, oldest first, with their changes read. */
function clientAudit(): AuditRow[] {
  return ormOf(api.db)
    .select()
    .from(schema.auditLog)
    .where(eq(schema.auditLog.entityType, 'client'))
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

function setVersion(clientId: string, version: number): void {
  ormOf(api.db)
    .update(schema.clients)
    .set({ version })
    .where(eq(schema.clients.id, clientId))
    .run();
}

describe('creating a client', () => {
  it('needs only a name, and audits who made it without personal data', async () => {
    const client = await created({ type: 'individual', name: PYOTR_IVANOV });

    expect(client).toEqual({
      id: expect.any(String) as string,
      type: 'individual',
      name: PYOTR_IVANOV,
      phone: null,
      contacts: null,
      email: null,
      address: null,
      notes: null,
      vehicleCount: 0,
      archivedAt: null,
      version: 1,
      createdAt: TEST_NOW,
      updatedAt: TEST_NOW,
    });
    expect((await list()).items).toEqual([client]);
    expect((await card(client.id)).json()).toEqual(client);
    const { userId, deviceId } = whoIs('front');
    expect(clientAudit()).toEqual([
      {
        at: TEST_NOW,
        action: 'client.created',
        actorId: userId,
        deviceId,
        entityType: 'client',
        entityId: client.id,
        changes: { type: [null, 'individual'], name: [null, null] },
      },
    ]);
  });

  it('keeps the texts as their schema trims them, and blank ones as none', async () => {
    const client = await created({
      type: 'organization',
      name: '  Moto  Club ',
      phone: ` ${PHONE} `,
      contacts: 'Ask for Pavel, +7 903 111-22-33',
      email: '   ',
      address: ' ',
      notes: null,
    });

    expect(client).toMatchObject({
      type: 'organization',
      name: 'Moto  Club',
      phone: PHONE,
      contacts: 'Ask for Pavel, +7 903 111-22-33',
      email: null,
      address: null,
      notes: null,
    });
    expect(ormOf(api.db).select().from(schema.clients).all()).toEqual([
      expect.objectContaining({ nameKey: 'moto club', phoneKey: '79261234567' }),
    ]);
    const [entry] = clientAudit();
    expect(entry?.changes).toEqual({
      type: [null, 'organization'],
      name: [null, null],
      phone: [null, null],
      contacts: [null, null],
    });
    // Without the IDs, whose random hex digits may spell a piece of the phone by chance.
    const audit = JSON.stringify(
      clientAudit().map(({ action, entityType, changes }) => ({ action, entityType, changes })),
    );
    for (const personal of ['Moto', '926', 'Pavel', '903']) expect(audit).not.toContain(personal);
  });

  it('refuses a create without an Idempotency-Key, or with a malformed one', async () => {
    const withoutKey = await api.app.inject({
      method: 'POST',
      url: '/api/v1/clients',
      headers: front,
      payload: { type: 'individual', name: 'Test Client' },
    });
    const malformed = await create({ type: 'individual', name: 'Test Client' }, { key: 'a b' });

    for (const response of [withoutKey, malformed]) {
      expect(response.statusCode).toBe(400);
      expect(code(response)).toBe('VALIDATION_FAILED');
    }
    expect(clientCount()).toBe(0);
  });

  it('answers a retry with the same key with the client as it is now, and keeps only its id', async () => {
    const key = newKey();
    const payload = { type: 'individual', name: 'Anna Smirnova' };
    const first = await create(payload, { key });
    expect(first.statusCode).toBe(201);
    const client = first.json<Client>();
    expect((await edit(client.id, { version: 1, phone: PHONE })).statusCode).toBe(200);

    const retry = await create(payload, { key });

    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual({ ...client, phone: PHONE, version: 2 });
    expect(clientCount()).toBe(1);
    expect(clientAudit().map((entry) => entry.action)).toEqual([
      'client.created',
      'client.updated',
    ]);
    expect(
      ormOf(api.db)
        .select({ operation: schema.operations.operation, result: schema.operations.result })
        .from(schema.operations)
        .all(),
    ).toEqual([{ operation: 'create_client', result: JSON.stringify({ id: client.id }) }]);
  });

  it('refuses the key of another request, or of another device', async () => {
    const key = newKey();
    const payload = { type: 'individual', name: 'Anna Smirnova' };
    expect((await create(payload, { key })).statusCode).toBe(201);
    const other = await signedInAs(api, { login: 'second', presets: ['receptionist'] });

    const anotherRequest = await create({ ...payload, name: 'Boris Smirnov' }, { key });
    const anotherDevice = await create(payload, { key, headers: other });

    for (const response of [anotherRequest, anotherDevice]) {
      expect(response.statusCode).toBe(422);
      expect(code(response)).toBe('IDEMPOTENCY_KEY_REUSED');
    }
    expect(clientCount()).toBe(1);
  });

  it('saves nothing for a possible duplicate by phone, and saves it once confirmed', async () => {
    addClient(api.db, api.workshopId, { name: 'Anna Smirnova', phone: PHONE });
    const key = newKey();
    const payload = { type: 'individual', name: 'Boris Smirnov', phone: SAME_PHONE };

    const refused = await create(payload, { key });

    expect(refused.statusCode).toBe(409);
    expect(code(refused)).toBe('POSSIBLE_DUPLICATE');
    expect(clientCount()).toBe(1);
    expect(clientAudit()).toEqual([]);
    expect(ormOf(api.db).select().from(schema.operations).all()).toEqual([]);

    const confirmed = await create({ ...payload, confirmDuplicate: true }, { key });

    expect(confirmed.statusCode).toBe(201);
    expect(confirmed.json()).toMatchObject({ name: 'Boris Smirnov', phone: SAME_PHONE });
    expect(clientCount()).toBe(2);
  });

  it('answers a possible duplicate by name, whatever its case and spacing', async () => {
    addClient(api.db, api.workshopId, { name: PYOTR_IVANOV });

    const response = await create({ type: 'individual', name: PYOTR_IVANOV_SPACED });

    expect(response.statusCode).toBe(409);
    expect(code(response)).toBe('POSSIBLE_DUPLICATE');
    expect(clientCount()).toBe(1);
  });

  it('counts an archived client as a possible duplicate, on a create and on an edit', async () => {
    addClient(api.db, api.workshopId, {
      name: 'Anna Smirnova',
      phone: PHONE,
      archivedAt: TEST_NOW,
    });
    const boris = addClient(api.db, api.workshopId, { name: 'Boris Smirnov' });

    const byName = await create({ type: 'individual', name: 'anna smirnova' });
    const byPhone = await create({ type: 'individual', name: 'Vera Smirnova', phone: SAME_PHONE });
    const renamed = await edit(boris, { version: 1, name: 'Anna  Smirnova' });
    const rephoned = await edit(boris, { version: 1, phone: SAME_PHONE });

    for (const response of [byName, byPhone, renamed, rephoned]) {
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('POSSIBLE_DUPLICATE');
    }
    expect(clientCount()).toBe(2);
    expect((await card(boris)).json()).toMatchObject({
      name: 'Boris Smirnov',
      phone: null,
      version: 1,
    });
  });

  it('gives a retry the client it made, though the client is a duplicate of it now', async () => {
    const key = newKey();
    const payload = { type: 'individual', name: 'Anna Smirnova', phone: PHONE };
    const first = await create(payload, { key });
    expect(first.statusCode).toBe(201);

    // The answer was lost; the form asks the check route again, which finds the client itself,
    // and the user saves anyway, with the same key. Or the form sends it again as it was.
    const confirmed = await create({ ...payload, confirmDuplicate: true }, { key });
    const unconfirmed = await create(payload, { key });

    for (const retry of [confirmed, unconfirmed]) {
      expect(retry.statusCode).toBe(201);
      expect(retry.json()).toEqual(first.json());
    }
    expect(clientCount()).toBe(1);
  });

  it('keeps the name, phone and email on one line, without what shows as nothing', async () => {
    const client = await created({
      type: 'individual',
      name: `An${ZERO_WIDTH_SPACE}na\tSmirnova`,
      phone: `+7 926${ZERO_WIDTH_SPACE} 123-45-67`,
      email: `anna${SOFT_HYPHEN}@example.com`,
    });

    expect(client).toMatchObject({
      name: 'Anna Smirnova',
      phone: PHONE,
      email: 'anna@example.com',
    });
    expect(await found({ query: 'anna smirnova' })).toEqual([client.id]);
    expect((await matches({ name: 'Anna Smirnova' })).map((match) => match.id)).toEqual([
      client.id,
    ]);
    const edited = await edit(client.id, { version: 1, name: `Anna${SOFT_HYPHEN} Petrova` });
    expect(edited.json()).toMatchObject({ name: 'Anna Petrova', version: 2 });
    expect(await found({ query: 'anna petrova' })).toEqual([client.id]);
  });

  it('finds a name with an unseen character before an accent, as the save finds it', async () => {
    // A soft hyphen between an e and its combining acute. The name is kept without it, and its
    // key joins the accent to its letter; the keys of the name as sent must do the same.
    const name = `Jose${SOFT_HYPHEN}\u0301 Test`;
    const client = await created({ type: 'individual', name });

    expect(client.name).toBe('Jose\u0301 Test');
    expect((await matches({ name })).map((match) => match.id)).toEqual([client.id]);
    expect(await found({ query: name })).toEqual([client.id]);
    expect(await found({ query: 'JOS\u00c9' })).toEqual([client.id]);
    const again = await create({ type: 'individual', name });
    expect(again.statusCode).toBe(409);
    expect(code(again)).toBe('POSSIBLE_DUPLICATE');
  });

  it('refuses a name that shows nothing, or an email that a control character breaks', async () => {
    const blank = await create({ type: 'individual', name: `${ZERO_WIDTH_SPACE}${SOFT_HYPHEN}` });
    const broken = await create({
      type: 'individual',
      name: 'Anna Smirnova',
      email: 'anna\u0001x@example.com',
    });
    const anna = addClient(api.db, api.workshopId, { name: 'Anna Smirnova' });
    const blanked = await edit(anna, { version: 1, name: ZERO_WIDTH_SPACE });

    for (const response of [blank, broken, blanked]) {
      expect(response.statusCode).toBe(400);
      expect(code(response)).toBe('VALIDATION_FAILED');
    }
    expect(clientCount()).toBe(1);
    expect((await card(anna)).json()).toMatchObject({ name: 'Anna Smirnova', version: 1 });
  });

  it('never counts two clients without a phone as duplicates', async () => {
    addClient(api.db, api.workshopId, { name: 'Anna Smirnova' });
    const unsure = addClient(api.db, api.workshopId, {
      name: 'Boris Smirnov',
      phone: 'ask at the desk',
    });

    expect(await created({ type: 'individual', name: 'Vera Smirnova' })).toMatchObject({
      phone: null,
    });
    expect(
      await created({ type: 'individual', name: 'Gleb Smirnov', phone: 'no phone' }),
    ).toMatchObject({ phone: 'no phone' });
    expect((await edit(unsure, { version: 1, phone: 'none', notes: 'Walk-in' })).statusCode).toBe(
      200,
    );
    expect(await matches({ phone: 'none' })).toEqual([]);
  });
});

describe('the duplicate check', () => {
  it('finds a client by its phone, however it is written', async () => {
    const anna = addClient(api.db, api.workshopId, { name: 'Anna Smirnova', phone: PHONE });
    addClient(api.db, api.workshopId, { name: 'Boris Smirnov', phone: '+7 903 000-00-00' });

    expect(await matches({ phone: SAME_PHONE })).toEqual([
      { id: anna, name: 'Anna Smirnova', phone: PHONE, archived: false },
    ]);
  });

  it('finds an archived client by its name, whatever its case and spacing', async () => {
    const pyotr = addClient(api.db, api.workshopId, {
      name: PYOTR_IVANOV,
      archivedAt: TEST_NOW,
    });

    expect(await matches({ name: PYOTR_IVANOV_SPACED })).toEqual([
      { id: pyotr, name: PYOTR_IVANOV, phone: null, archived: true },
    ]);
  });

  it('checks only what is sent, and leaves out the client an edit names', async () => {
    const anna = addClient(api.db, api.workshopId, { name: 'Anna Smirnova', phone: PHONE });
    const boris = addClient(api.db, api.workshopId, { name: 'Boris Smirnov', phone: PHONE });

    // Anna's own phone, sent with a name she doesn't have, finds the name's client alone.
    expect(
      (await matches({ name: 'Boris Smirnov', phone: PHONE, exceptClientId: anna })).map(
        (match) => match.id,
      ),
    ).toEqual([boris]);
    expect((await matches({ name: 'Anna Smirnova' })).map((m) => m.id)).toEqual([anna]);
    expect(
      (await matches({ name: 'Boris Smirnov', phone: PHONE })).map((match) => match.id),
    ).toEqual([anna, boris]);
    expect(await matches({})).toEqual([]);
    expect(await matches({ name: '  ', phone: '' })).toEqual([]);
    expect(await matches({ phone: 'no phone' })).toEqual([]);
  });

  it("ignores, for an edit, a name or phone whose key is its client's own, as the save does", async () => {
    // Boris shares a phone with Anna, and his name with a namesake: both were accepted.
    const anna = addClient(api.db, api.workshopId, { name: 'Anna Smirnova', phone: PHONE });
    const boris = addClient(api.db, api.workshopId, { name: 'Boris Smirnov', phone: PHONE });
    const namesake = addClient(api.db, api.workshopId, { name: 'Boris Smirnov' });
    const vera = addClient(api.db, api.workshopId, { name: 'Vera Smirnova' });
    const ids = (matched: ClientDuplicates['matches']) => matched.map((match) => match.id).sort();

    // His name in another case, and his phone written another way, change nothing.
    const unchanged = { name: 'BORIS  smirnov', phone: SAME_PHONE };
    expect(await matches({ ...unchanged, exceptClientId: boris })).toEqual([]);
    expect((await edit(boris, { version: 1, ...unchanged })).statusCode).toBe(200);

    // What an edit changes is still checked, and only that.
    const renamed = { name: 'Vera Smirnova', phone: SAME_PHONE };
    expect(ids(await matches({ ...renamed, exceptClientId: boris }))).toEqual([vera]);
    expect(code(await edit(boris, { version: 2, ...renamed }))).toBe('POSSIBLE_DUPLICATE');

    // Without a client of this workshop to edit, every key sent is checked.
    const theirs = addClient(api.db, addWorkshop(api.db, 'Other workshop'), {
      name: 'Boris Smirnov',
      phone: PHONE,
    });
    for (const exceptClientId of [undefined, theirs]) {
      expect(ids(await matches({ ...unchanged, exceptClientId }))).toEqual(
        [anna, boris, namesake].sort(),
      );
    }
  });
});

describe('the list', () => {
  it('finds a client by every word of its name, in any order and case', async () => {
    const pyotr = addClient(api.db, api.workshopId, { name: PYOTR_IVANOV });
    addClient(api.db, api.workshopId, { name: 'Anna Smirnova' });

    for (const query of [IVANOV, PETR, IVANOV_PYOTR, ` ${PYOTR_IVANOV_SPACED} `]) {
      expect(await found({ query }), query).toEqual([pyotr]);
    }
    expect(await found({ query: `${IVANOV} Smirnova` })).toEqual([]);
    // Neither % nor _ is a wildcard.
    expect(await found({ query: '%' })).toEqual([]);
    expect(await found({ query: '_' })).toEqual([]);
  });

  it('finds a client by 3 digits or more of its phone, with 8 read as 7 at the start', async () => {
    const anna = addClient(api.db, api.workshopId, { name: 'Anna Smirnova', phone: PHONE });
    addClient(api.db, api.workshopId, { name: 'Boris Smirnov', phone: '+7 903 000-00-00' });

    expect(await found({ query: '926123' })).toEqual([anna]);
    expect(await found({ query: '8 926 123' })).toEqual([anna]);
    expect(await found({ query: '92' })).toEqual([]);

    const vera = addClient(api.db, api.workshopId, {
      name: 'Vera Smirnova',
      phone: '926 123-45-67',
    });

    expect(await found({ query: '+7 926 123' })).toEqual([anna, vera]);
  });

  it('finds a client by letters and digits together only where its name has the letters', async () => {
    const anna = addClient(api.db, api.workshopId, {
      name: 'Anna Smirnova',
      phone: '+7 903 111-22-33',
    });
    const vera = addClient(api.db, api.workshopId, {
      name: 'Vera Kozlova',
      phone: '+7 903 444-55-66',
    });
    const gleb = addClient(api.db, api.workshopId, { name: 'Gleb 903 Motors' });
    addClient(api.db, api.workshopId, { name: 'Boris Smirnov', phone: PHONE });

    // By phone, each word with a letter in it must be in the name as well.
    expect(await found({ query: 'Smirnova 903' })).toEqual([anna]);
    expect(await found({ query: '903 SMIRNOVA' })).toEqual([anna]);
    expect(await found({ query: 'Smirnova 8 903' })).toEqual([anna]);
    expect(await found({ query: 'Kozlova 903-444' })).toEqual([vera]);
    expect(await found({ query: 'Petrova 903' })).toEqual([]);
    // By name, every word counts, one of digits too.
    expect(await found({ query: 'motors 903' })).toEqual([gleb]);
    // Digits alone search the phones, and the names, as before.
    expect(await found({ query: '903' })).toEqual([anna, gleb, vera]);
    expect(await found({ query: '+7 903' })).toEqual([anna, vera]);
  });

  it('lists the active clients, or the archived ones alone', async () => {
    const anna = addClient(api.db, api.workshopId, { name: 'Anna Smirnova' });
    const boris = addClient(api.db, api.workshopId, {
      name: 'Boris Smirnov',
      archivedAt: TEST_NOW,
    });

    expect(await found()).toEqual([anna]);
    expect(await found({ archived: 'false' })).toEqual([anna]);
    expect(await found({ archived: 'true' })).toEqual([boris]);
    expect(await found({ query: 'smirnov' })).toEqual([anna]);
    expect(await found({ query: 'smirnov', archived: 'true' })).toEqual([boris]);
  });

  it("gives each client's number of active vehicles", async () => {
    const anna = addClient(api.db, api.workshopId, { name: 'Anna Smirnova' });
    addClient(api.db, api.workshopId, { name: 'Boris Smirnov' });
    addVehicle(api.db, api.workshopId, anna);
    addVehicle(api.db, api.workshopId, anna, { make: 'Yamaha', model: 'XT660R' });
    addVehicle(api.db, api.workshopId, anna, { archivedAt: TEST_NOW });

    expect((await list()).items.map(({ name, vehicleCount }) => ({ name, vehicleCount }))).toEqual([
      { name: 'Anna Smirnova', vehicleCount: 2 },
      { name: 'Boris Smirnov', vehicleCount: 0 },
    ]);
    expect((await card(anna)).json()).toMatchObject({ vehicleCount: 2 });
  });

  it('pages through 120 clients, each once, in name order', async () => {
    // Forty names, each for three clients, so that two pages part between clients of one name.
    for (let round = 0; round < 3; round += 1) {
      for (let index = 39; index >= 0; index -= 1) {
        addClient(api.db, api.workshopId, { name: `Client ${String(index).padStart(2, '0')}` });
      }
    }
    const inOrder = ormOf(api.db)
      .select({ id: schema.clients.id, nameKey: schema.clients.nameKey })
      .from(schema.clients)
      .all()
      .sort((a, b) => compare(a.nameKey, b.nameKey) || compare(a.id, b.id))
      .map((row) => row.id);

    const first = await list({ limit: '50' });
    const second = await list({ limit: '50', cursor: cursorOf(first) });
    const third = await list({ limit: '50', cursor: cursorOf(second) });

    expect([first.items.length, second.items.length, third.items.length]).toEqual([50, 50, 20]);
    expect(third.nextCursor).toBeNull();
    expect([...first.items, ...second.items, ...third.items].map((client) => client.id)).toEqual(
      inOrder,
    );
    expect((await list()).items).toEqual(first.items);
  });

  it('refuses a cursor sent with another query or filter', async () => {
    for (let index = 0; index < 3; index += 1) {
      addClient(api.db, api.workshopId, { name: `Client ${index}` });
    }
    const first = await list({ limit: '1', query: 'client' });
    const cursor = cursorOf(first);
    // It is bound to the list's name as well as to the search, so no other list's cursor fits.
    expect(
      encodeCursor(
        { key: 'client 0', id: first.items[0]?.id ?? '' },
        { list: 'clients', query: 'client', archived: false },
      ),
    ).toBe(cursor);

    const others: Record<string, string>[] = [
      { cursor },
      { cursor, query: 'client 1' },
      { cursor, query: 'client', archived: 'true' },
      { cursor: 'not a cursor', query: 'client' },
      // Another list's cursor, made for the same search.
      {
        cursor: encodeCursor(
          { key: 'client 0', id: first.items[0]?.id ?? '' },
          { list: 'vehicles', query: 'client', archived: false },
        ),
        query: 'client',
      },
    ];
    for (const query of others) {
      const response = await api.app.inject({
        method: 'GET',
        url: '/api/v1/clients',
        query: { limit: '1', ...query },
        headers: front,
      });
      expect(response.statusCode, JSON.stringify(query)).toBe(400);
      expect(code(response)).toBe('BAD_REQUEST');
    }
    // The same search, typed in another case and spacing, keeps its cursor.
    expect((await list({ limit: '1', query: '  CLIENT ', cursor })).items).toEqual(
      (await list({ limit: '1', query: 'client', cursor })).items,
    );
  });
});

describe('a client', () => {
  it('is shown whether active or archived, and an unknown one is NOT_FOUND', async () => {
    const archived = addClient(api.db, api.workshopId, {
      name: 'Anna Smirnova',
      archivedAt: TEST_NOW,
    });

    expect((await card(archived)).json()).toMatchObject({ id: archived, archivedAt: TEST_NOW });
    const unknown = await card('00000000-0000-7000-8000-000000000000');
    expect(unknown.statusCode).toBe(404);
    expect(code(unknown)).toBe('NOT_FOUND');
  });
});

describe('editing a client', () => {
  it('changes the fields sent, and audits the personal ones by name only', async () => {
    const anna = addClient(api.db, api.workshopId, { name: 'Anna Smirnova', notes: 'Old note' });
    api.clock.now += 60_000;

    const response = await edit(anna, {
      version: 1,
      type: 'organization',
      name: 'Anna Petrova',
      phone: SAME_PHONE,
      notes: '',
      email: null,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      id: anna,
      type: 'organization',
      name: 'Anna Petrova',
      phone: SAME_PHONE,
      contacts: null,
      email: null,
      address: null,
      notes: null,
      vehicleCount: 0,
      archivedAt: null,
      version: 2,
      createdAt: TEST_NOW,
      updatedAt: api.clock.now,
    });
    expect(await found({ query: 'petrova' })).toEqual([anna]);
    expect(await found({ query: '926123' })).toEqual([anna]);
    expect(await found({ query: 'smirnova' })).toEqual([]);
    const { userId, deviceId } = whoIs('front');
    expect(clientAudit()).toEqual([
      {
        at: api.clock.now,
        action: 'client.updated',
        actorId: userId,
        deviceId,
        entityType: 'client',
        entityId: anna,
        changes: {
          type: ['individual', 'organization'],
          name: [null, null],
          phone: [null, null],
          notes: [null, null],
        },
      },
    ]);
  });

  it('keeps the version of an edit that changes nothing, and records nothing', async () => {
    const anna = addClient(api.db, api.workshopId, { name: 'Anna Smirnova', phone: PHONE });
    api.clock.now += 60_000;

    const response = await edit(anna, {
      version: 1,
      name: 'Anna Smirnova',
      phone: PHONE,
      notes: '',
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ version: 1, updatedAt: TEST_NOW });
    expect(clientAudit()).toEqual([]);
  });

  it('answers a version read before another change with CONFLICT, which keeps that change', async () => {
    const anna = addClient(api.db, api.workshopId, { name: 'Anna Smirnova' });
    setVersion(anna, 3);
    const second = await signedInAs(api, { login: 'second', presets: ['receptionist'] });

    const first = await edit(anna, { version: 3, notes: 'First' });
    const late = await edit(anna, { version: 3, notes: 'Second' }, second);

    expect(first.statusCode).toBe(200);
    expect(late.statusCode).toBe(409);
    expect(code(late)).toBe('CONFLICT');
    expect((await card(anna)).json()).toMatchObject({ notes: 'First', version: 4 });
  });

  it('checks only the name or phone it changes for duplicates', async () => {
    addClient(api.db, api.workshopId, { name: 'Anna Smirnova', phone: PHONE });
    const boris = addClient(api.db, api.workshopId, { name: 'Boris Smirnov', phone: PHONE });
    const vera = addClient(api.db, api.workshopId, { name: 'Vera Smirnova' });

    // The shared phone was accepted, so a new name that no one else has needs no confirmation;
    // nor does the same phone written another way.
    expect((await edit(boris, { version: 1, name: 'Boris Petrov' })).statusCode).toBe(200);
    expect((await edit(boris, { version: 2, phone: SAME_PHONE })).statusCode).toBe(200);

    const sameName = await edit(boris, { version: 3, name: 'anna  smirnova' });
    const samePhone = await edit(vera, { version: 1, phone: SAME_PHONE });

    for (const response of [sameName, samePhone]) {
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('POSSIBLE_DUPLICATE');
    }
    expect((await card(boris)).json()).toMatchObject({ name: 'Boris Petrov', version: 3 });
    const confirmed = await edit(boris, {
      version: 3,
      name: 'anna  smirnova',
      confirmDuplicate: true,
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json()).toMatchObject({ name: 'anna  smirnova', version: 4 });
  });

  it('refuses an archived client, whatever the version: it is restored first', async () => {
    const anna = addClient(api.db, api.workshopId, {
      name: 'Anna Smirnova',
      archivedAt: TEST_NOW,
    });

    for (const version of [1, 0]) {
      const response = await edit(anna, { version, notes: 'Too late' });
      expect(response.statusCode).toBe(422);
      expect(code(response)).toBe('CLIENT_ARCHIVED');
    }
    expect((await card(anna)).json()).toMatchObject({ notes: null, version: 1 });
  });
});

describe('archiving a client', () => {
  it('takes it out of the list and search, keeps its card and vehicles, until it is restored', async () => {
    const anna = addClient(api.db, api.workshopId, { name: 'Anna Smirnova', phone: PHONE });
    const vehicle = addVehicle(api.db, api.workshopId, anna);
    api.clock.now += 60_000;

    const archived = await archive(anna, 1);

    expect(archived.statusCode).toBe(200);
    expect(archived.json()).toMatchObject({
      id: anna,
      archivedAt: api.clock.now,
      version: 2,
      updatedAt: api.clock.now,
      vehicleCount: 1,
    });
    expect(await found()).toEqual([]);
    expect(await found({ query: 'anna' })).toEqual([]);
    expect(await found({ query: '926123' })).toEqual([]);
    expect(await found({ archived: 'true' })).toEqual([anna]);
    expect((await card(anna)).json()).toEqual(archived.json());
    expect(
      ormOf(api.db).select().from(schema.vehicles).where(eq(schema.vehicles.id, vehicle)).get(),
    ).toMatchObject({ archivedAt: null });
    expect(code(await edit(anna, { version: 2, notes: 'Still here?' }))).toBe('CLIENT_ARCHIVED');

    const restored = await restore(anna, 2);

    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toMatchObject({ archivedAt: null, version: 3, vehicleCount: 1 });
    expect(await found({ query: 'anna' })).toEqual([anna]);
    const { userId, deviceId } = whoIs('front');
    const entry = { at: api.clock.now, actorId: userId, deviceId, entityType: 'client' };
    expect(clientAudit()).toEqual([
      {
        ...entry,
        action: 'client.archived',
        entityId: anna,
        changes: { archived: [false, true] },
      },
      {
        ...entry,
        action: 'client.restored',
        entityId: anna,
        changes: { archived: [true, false] },
      },
    ]);
  });

  it('answers a retry with the client as it is, whatever the version', async () => {
    const anna = addClient(api.db, api.workshopId, { name: 'Anna Smirnova' });
    const boris = addClient(api.db, api.workshopId, { name: 'Boris Smirnov' });
    const first = await archive(anna, 1);
    api.clock.now += 60_000;

    const retry = await archive(anna, 1);
    const active = await restore(boris, 7);

    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toEqual(first.json());
    expect(active.statusCode).toBe(200);
    expect(active.json()).toMatchObject({ id: boris, archivedAt: null, version: 1 });
    expect(clientAudit().map((entry) => entry.action)).toEqual(['client.archived']);
  });

  it('answers a version read before another change with CONFLICT', async () => {
    const anna = addClient(api.db, api.workshopId, { name: 'Anna Smirnova' });
    const boris = addClient(api.db, api.workshopId, {
      name: 'Boris Smirnov',
      archivedAt: TEST_NOW,
    });
    setVersion(anna, 2);
    setVersion(boris, 2);

    for (const response of [await archive(anna, 1), await restore(boris, 1)]) {
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('CONFLICT');
    }
    expect(await found()).toEqual([anna]);
    expect(clientAudit()).toEqual([]);
  });
});

describe('another workshop', () => {
  it('never shows or changes its clients, nor counts them as duplicates', async () => {
    const other = addWorkshop(api.db, 'Other workshop');
    const theirs = addClient(api.db, other, { name: 'Anna Smirnova', phone: PHONE });

    expect(await found()).toEqual([]);
    expect(await found({ query: 'anna' })).toEqual([]);
    expect(await found({ query: '926123' })).toEqual([]);
    expect(await matches({ name: 'Anna Smirnova', phone: PHONE })).toEqual([]);
    for (const response of [
      await card(theirs),
      await edit(theirs, { version: 1, notes: 'Mine now' }),
      await archive(theirs, 1),
      await restore(theirs, 1),
    ]) {
      expect(response.statusCode).toBe(404);
      expect(code(response)).toBe('NOT_FOUND');
    }
    expect(
      await created({ type: 'individual', name: 'Anna Smirnova', phone: PHONE }),
    ).toMatchObject({ name: 'Anna Smirnova' });
    expect(
      ormOf(api.db).select().from(schema.clients).where(eq(schema.clients.id, theirs)).get(),
    ).toMatchObject({ notes: null, archivedAt: null, version: 1 });
  });
});

describe('permissions', () => {
  it('keep a user without clients.read from the list and the duplicate check', async () => {
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });

    for (const response of [
      await api.app.inject({ method: 'GET', url: '/api/v1/clients', headers: mechanic }),
      await duplicates({ phone: PHONE }, mechanic),
    ]) {
      expect(response.statusCode).toBe(403);
      expect(code(response)).toBe('FORBIDDEN');
    }
  });
});

describe('the test factories', () => {
  it('add a client, a vehicle and a reading with the keys the server computes', async () => {
    const authorId = await addUser(api.db, api.workshopId, { login: 'author' });
    const clientId = addClient(api.db, api.workshopId, {
      name: '  Test   Client ',
      phone: '8 (926) 123-45-67',
    });
    const vehicleId = addVehicle(api.db, api.workshopId, clientId, {
      vin: 'jh2 pc40a0xm000001',
      registration: '1234 ab 77',
    });
    addReading(api.db, api.workshopId, vehicleId, authorId, {
      value: 12_345,
      takenOn: '2026-12-01',
    });
    const orm = ormOf(api.db);

    expect(orm.select().from(schema.clients).all()).toContainEqual(
      expect.objectContaining({ id: clientId, nameKey: 'test client', phoneKey: '79261234567' }),
    );
    expect(orm.select().from(schema.vehicles).all()).toContainEqual(
      expect.objectContaining({
        id: vehicleId,
        titleKey: 'honda cb500x',
        vin: 'JH2 PC40A0XM000001',
        vinKey: 'JH2PC40A0XM000001',
      }),
    );
    expect(orm.select().from(schema.vehicleReadings).all()).toContainEqual(
      expect.objectContaining({ vehicleId, type: 'mileage', value: 12_345, unit: 'km' }),
    );
  });
});

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
