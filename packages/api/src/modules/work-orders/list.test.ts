// The list of work orders: its filters, its search and its pages, within the caller's scope: the
// acceptance criteria of docs/modules/work-orders.md 21, 27, 28 (the filters the service history
// reads with), 32 and 40.
import { errorResponse, workOrderPage, type WorkOrderPage } from '@motoservice/contracts';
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
  type TestWorkOrder,
} from '../../testing.ts';

const VIN = 'JH2PC40A0XM000125';

let api: TestApi;
let clientId: string;
let vehicleId: string;
let owner: Record<string, string>;
let ownerId: string;

beforeEach(async () => {
  api = await buildTestApi();
  clientId = addClient(api.db, api.workshopId, { name: 'Anna Test', phone: '+7 926 125-45-67' });
  vehicleId = addVehicle(api.db, api.workshopId, clientId, {
    make: 'Honda',
    model: 'Africa Twin',
    year: 2020,
    vin: VIN,
    registration: '1234 AB 77',
  });
  owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });
  ownerId = userId('owner');
});

afterEach(async () => {
  await api.app.close();
});

function errorCode(response: { json: () => unknown }): string {
  return errorResponse.parse(response.json()).error.code;
}

/** The id of the user with LOGIN. */
function userId(login: string): string {
  const row = api.db
    .prepare<[string], { id: string }>('SELECT id FROM users WHERE login = ?')
    .get(login);
  if (row === undefined) throw new Error(`No user ${login}`);
  return row.id;
}

/** Adds an order of the test client's vehicle, created by the owner unless ORDER says otherwise. */
function addOrder(order: Partial<TestWorkOrder> = {}): string {
  return addWorkOrder(api.db, api.workshopId, {
    clientId,
    vehicleId,
    createdBy: ownerId,
    ...order,
  });
}

function listOrders(query: Record<string, string>, headers: Record<string, string> = owner) {
  return api.app.inject({
    method: 'GET',
    url: `/api/v1/work-orders?${new URLSearchParams(query).toString()}`,
    headers,
  });
}

async function page(
  query: Record<string, string> = {},
  headers: Record<string, string> = owner,
): Promise<WorkOrderPage> {
  const response = await listOrders(query, headers);
  expect(response.statusCode, response.body).toBe(200);
  return workOrderPage.parse(response.json());
}

/** The numbers of the orders on the page QUERY reads. */
async function numbers(
  query: Record<string, string> = {},
  headers: Record<string, string> = owner,
): Promise<number[]> {
  return (await page(query, headers)).items.map((item) => item.number);
}

describe('the list', () => {
  it('lists the open orders by default, newest first by number, and the statuses asked for', async () => {
    addOrder({ status: 'draft' });
    addOrder({ status: 'accepted' });
    addOrder({ status: 'closed' });
    addOrder({ status: 'cancelled' });
    addOrder({ status: 'on_hold', heldFrom: 'in_progress' });
    addOrder({ status: 'ready' });

    expect(await numbers()).toEqual([6, 5, 2, 1]);
    expect(await numbers({ status: 'open' })).toEqual([6, 5, 2, 1]);
    expect(await numbers({ status: 'active' })).toEqual([6, 5, 2]);
    expect(await numbers({ status: 'all' })).toEqual([6, 5, 4, 3, 2, 1]);
    expect(await numbers({ status: 'closed,cancelled' })).toEqual([4, 3]);
    expect(await numbers({ status: 'closed' })).toEqual([3]);
  });

  it('lists the types asked for', async () => {
    addOrder({ type: 'repair' });
    addOrder({ type: 'maintenance' });
    addOrder({ type: 'tire_service' });

    expect(await numbers({ type: 'repair,tire_service' })).toEqual([3, 1]);
    expect(await numbers({ type: 'maintenance' })).toEqual([2]);
  });

  it("lists a user's orders, mine included, whether responsible or performer (My orders)", async () => {
    const mechanicId = await addUser(api.db, api.workshopId, {
      login: 'mechanic',
      presets: ['mechanic'],
    });
    addOrder({ responsibleId: mechanicId });
    addOrder({ performerIds: [mechanicId] });
    addOrder({ responsibleId: ownerId, performerIds: [mechanicId] });
    addOrder({ responsibleId: ownerId });
    addOrder();

    expect(await numbers({ assigneeId: mechanicId })).toEqual([3, 2, 1]);
    expect(await numbers({ assigneeId: 'me' })).toEqual([4, 3]);
  });

  it("lists a client's orders and a vehicle's, as the cards' histories read them (criterion 28)", async () => {
    const otherClient = addClient(api.db, api.workshopId, { name: 'Boris Test' });
    const otherVehicle = addVehicle(api.db, api.workshopId, otherClient);
    addOrder({ status: 'closed' });
    addOrder({ status: 'cancelled' });
    addOrder();
    addOrder({ clientId: otherClient, vehicleId: otherVehicle });

    expect(await numbers({ clientId, status: 'all' })).toEqual([3, 2, 1]);
    expect(await numbers({ vehicleId, status: 'closed' })).toEqual([1]);
    expect(await numbers({ vehicleId: otherVehicle })).toEqual([4]);
    expect(await numbers({ clientId: otherClient, vehicleId })).toEqual([]);
  });

  it('gives each row its client, vehicle, responsible person, dates, total and readings (criterion 40)', async () => {
    const mechanicId = await addUser(api.db, api.workshopId, {
      login: 'mechanic',
      displayName: 'Ivan Mechanic',
      presets: ['mechanic'],
      status: 'deactivated',
    });
    const orderId = addOrder({
      status: 'in_progress',
      dueOn: '2026-12-29',
      responsibleId: mechanicId,
      items: [{ price: 150_000, quantity: 2000 }],
    });
    addReading(api.db, api.workshopId, vehicleId, ownerId, {
      value: 12_000,
      takenOn: '2026-12-01',
      workOrderId: orderId,
    });
    addReading(api.db, api.workshopId, vehicleId, ownerId, {
      value: 12_100,
      takenOn: '2026-12-02',
      workOrderId: orderId,
    });
    addReading(api.db, api.workshopId, vehicleId, ownerId, {
      type: 'engine_hours',
      value: 95,
      takenOn: '2026-12-02',
      workOrderId: orderId,
    });
    // A reading by hand isn't the order's.
    addReading(api.db, api.workshopId, vehicleId, ownerId, {
      value: 12_500,
      takenOn: '2026-12-20',
    });
    addOrder({ status: 'ready', dueOn: '2026-12-29' });

    const [ready, row] = (await page()).items;
    const { mileage, engineHours, ...fields } = row ?? { mileage: null, engineHours: null };

    expect(mileage).toMatchObject({ value: 12_100, unit: 'km', workOrderId: orderId });
    expect(engineHours).toMatchObject({ value: 95, unit: 'h', workOrderId: orderId });
    expect(fields).toEqual({
      id: orderId,
      number: 1,
      type: 'repair',
      status: 'in_progress',
      heldFrom: null,
      client: { id: clientId, name: 'Anna Test' },
      vehicle: { id: vehicleId, title: 'Honda Africa Twin 2020', registration: '1234 AB 77' },
      responsible: { id: mechanicId, name: 'Ivan Mechanic', active: false },
      dueOn: '2026-12-29',
      overdue: true,
      acceptedAt: TEST_NOW,
      closedAt: null,
      total: 300_000,
      currency: 'RUB',
    });
    expect(ready).toMatchObject({
      number: 2,
      overdue: false,
      responsible: null,
      mileage: null,
      engineHours: null,
    });
  });
});

describe('the search (criterion 27)', () => {
  it('finds an order by its number, exactly, after an optional numero sign or #', async () => {
    for (let n = 0; n < 12; n += 1) addOrder();

    expect(await numbers({ query: '\u2116 12' })).toEqual([12]);
    expect(await numbers({ query: '\u211612' })).toEqual([12]);
    expect(await numbers({ query: '#1' })).toEqual([1]);
    expect(await numbers({ query: '# 13' })).toEqual([]);
    // A number that long is no order's.
    expect(await numbers({ query: '#1234567890123456789' })).toEqual([]);
    // Full-width digits and a full-width #, as a phone's keyboard may type them.
    expect(await numbers({ query: '\uff03\uff11\uff12' })).toEqual([12]);
    expect(await numbers({ query: '\u2116\uff11\uff12' })).toEqual([12]);
    expect(await numbers({ query: '\uff11\uff12' })).toEqual([12]);
  });

  it('puts the order with the number of a query of digits first, on the first page only, then the rest', async () => {
    const otherClient = addClient(api.db, api.workshopId, {
      name: 'Boris Test',
      phone: '+7 903 000-00-00',
    });
    const otherVehicle = addVehicle(api.db, api.workshopId, otherClient);
    // Orders 1 to 4 are Anna's, whose phone holds 125; order 5 is Boris's.
    for (let n = 0; n < 4; n += 1) addOrder();
    addOrder({ clientId: otherClient, vehicleId: otherVehicle });
    api.db.prepare('UPDATE work_orders SET number = 125 WHERE number = 5').run();

    const first = await page({ query: '125', limit: '2' });

    expect(first.items.map((item) => item.number)).toEqual([125, 4]);
    expect(first.items[0]?.client?.name).toBe('Boris Test');
    const second = await page({ query: '125', limit: '2', cursor: first.nextCursor ?? '' });
    expect(second.items.map((item) => item.number)).toEqual([3, 2]);
    const third = await page({ query: '125', limit: '2', cursor: second.nextCursor ?? '' });
    expect(third.items.map((item) => item.number)).toEqual([1]);
    expect(third.nextCursor).toBeNull();
  });

  it('pages on after a first page that held only the order with the number', async () => {
    const otherClient = addClient(api.db, api.workshopId, { name: 'Boris Test' });
    addOrder();
    addOrder();
    addOrder({ clientId: otherClient, vehicleId: addVehicle(api.db, api.workshopId, otherClient) });
    api.db.prepare('UPDATE work_orders SET number = 125 WHERE number = 3').run();

    const first = await page({ query: '125', limit: '1' });
    const second = await page({ query: '125', limit: '1', cursor: first.nextCursor ?? '' });
    const third = await page({ query: '125', limit: '1', cursor: second.nextCursor ?? '' });

    expect([first, second, third].map(({ items }) => items.map((item) => item.number))).toEqual([
      [125],
      [2],
      [1],
    ]);
    expect(third.nextCursor).toBeNull();
  });

  it("finds a client's orders by the words of their name or the digits of their phone", async () => {
    const otherClient = addClient(api.db, api.workshopId, {
      name: 'Boris Smirnov',
      phone: '+7 903 111-22-33',
    });
    addOrder();
    addOrder({ clientId: otherClient, vehicleId: addVehicle(api.db, api.workshopId, otherClient) });

    expect(await numbers({ query: 'anna' })).toEqual([1]);
    expect(await numbers({ query: 'test ANNA' })).toEqual([1]);
    expect(await numbers({ query: '926125' })).toEqual([1]);
    expect(await numbers({ query: '8 903 111' })).toEqual([2]);
    expect(await numbers({ query: 'smirnov 903' })).toEqual([2]);
    expect(await numbers({ query: 'anna 903' })).toEqual([]);
  });

  it("finds a vehicle's orders by its VIN, registration, or make and model", async () => {
    const otherClient = addClient(api.db, api.workshopId, { name: 'Boris Test' });
    addOrder();
    addOrder({
      clientId: otherClient,
      vehicleId: addVehicle(api.db, api.workshopId, otherClient, {
        make: 'Yamaha',
        model: 'MT-07',
      }),
    });

    expect(await numbers({ query: 'xm000125' })).toEqual([1]);
    expect(await numbers({ query: '1234ab' })).toEqual([1]);
    expect(await numbers({ query: 'africa honda' })).toEqual([1]);
    expect(await numbers({ query: 'yamaha' })).toEqual([2]);
  });

  it('finds the orders of archived clients and vehicles too', async () => {
    addOrder({ status: 'closed' });
    api.db.prepare('UPDATE clients SET archived_at = ? WHERE id = ?').run(TEST_NOW, clientId);
    api.db.prepare('UPDATE vehicles SET archived_at = ? WHERE id = ?').run(TEST_NOW, vehicleId);

    expect(await numbers({ query: 'anna', status: 'all' })).toEqual([1]);
    expect(await numbers({ query: VIN, status: 'all' })).toEqual([1]);
  });

  it('keeps the filters in a search', async () => {
    addOrder({ status: 'closed' });
    addOrder();

    expect(await numbers({ query: 'anna' })).toEqual([2]);
    expect(await numbers({ query: '1' })).toEqual([]);
    expect(await numbers({ query: '1', status: 'all' })).toEqual([1]);
  });
});

describe('the pages (criterion 27)', () => {
  it('gives 120 orders 50 at a time, each once, newest first', async () => {
    for (let n = 0; n < 120; n += 1) addOrder();

    const seen: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: Record<string, string> = { limit: '50', ...(cursor && { cursor }) };
      const next = await page(query);
      seen.push(...next.items.map((item) => item.number));
      cursor = next.nextCursor;
      pages += 1;
    } while (cursor !== null);

    expect(pages).toBe(3);
    expect(seen).toEqual(Array.from({ length: 120 }, (_, n) => 120 - n));
  });

  it('pages on past the orders added between its pages, each order once', async () => {
    for (let n = 0; n < 5; n += 1) addOrder();

    const first = await page({ limit: '2' });
    addOrder();
    addOrder();
    const second = await page({ limit: '2', cursor: first.nextCursor ?? '' });
    const third = await page({ limit: '2', cursor: second.nextCursor ?? '' });

    expect([first, second, third].map(({ items }) => items.map((item) => item.number))).toEqual([
      [5, 4],
      [3, 2],
      [1],
    ]);
    expect(third.nextCursor).toBeNull();
    expect(await numbers({ limit: '2' })).toEqual([7, 6]);
  });

  it('pages on with a cursor of the same search typed another way', async () => {
    const otherClient = addClient(api.db, api.workshopId, { name: 'Boris Test' });
    addOrder();
    addOrder();
    addOrder({ clientId: otherClient, vehicleId: addVehicle(api.db, api.workshopId, otherClient) });

    const first = await page({ query: 'Anna  Test', limit: '1' });
    const second = await page({ query: 'anna test', limit: '1', cursor: first.nextCursor ?? '' });

    expect([first, second].map(({ items }) => items.map((item) => item.number))).toEqual([
      [2],
      [1],
    ]);
    // #125 and the numero sign with 125 are one search; 125 alone is another.
    const byNumber = encodeCursor(
      { key: '200', id: 'x' },
      {
        list: 'work-orders',
        query: '#125',
        status: 'open',
        type: undefined,
        assigneeId: undefined,
        clientId: undefined,
        vehicleId: undefined,
      },
    );
    expect((await listOrders({ query: '\u2116 125', cursor: byNumber })).statusCode).toBe(200);
    expect((await listOrders({ query: '#0125', cursor: byNumber })).statusCode).toBe(200);
    const digits = await listOrders({ query: '125', cursor: byNumber });
    expect([digits.statusCode, errorCode(digits)]).toEqual([400, 'BAD_REQUEST']);
  });

  it("refuses a cursor of other filters, another list's, or one it never gave", async () => {
    addOrder();
    addOrder();
    const { nextCursor } = await page({ limit: '1' });

    const answers = [
      await listOrders({ limit: '1', status: 'all', cursor: nextCursor ?? '' }),
      await listOrders({ cursor: encodeCursor({ key: 'anna', id: 'x' }, { list: 'clients' }) }),
      await listOrders({ cursor: 'not-a-cursor' }),
      await listOrders({
        cursor: encodeCursor(
          { key: 'not-a-number', id: 'x' },
          {
            list: 'work-orders',
            query: undefined,
            status: 'open',
            type: undefined,
            assigneeId: undefined,
            clientId: undefined,
            vehicleId: undefined,
          },
        ),
      }),
    ];

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual(
      Array.from({ length: 4 }, () => [400, 'BAD_REQUEST']),
    );
  });
});

describe('the scope (decisions 5 and 15, criterion 21)', () => {
  it('lists only the orders a mechanic is assigned to or created, and the history of their vehicles without the client', async () => {
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });
    const mechanicId = userId('mechanic');
    const otherClient = addClient(api.db, api.workshopId, { name: 'Boris Test' });
    const otherVehicle = addVehicle(api.db, api.workshopId, otherClient);
    addOrder({ status: 'closed' });
    addOrder({ status: 'cancelled' });
    addOrder({ performerIds: [mechanicId] });
    addOrder({ responsibleId: ownerId });
    addOrder({ clientId: otherClient, vehicleId: otherVehicle, status: 'closed' });
    addOrder({ clientId: otherClient, vehicleId: otherVehicle, createdBy: mechanicId });

    expect(await numbers({}, mechanic)).toEqual([6, 3]);
    expect(await numbers({ assigneeId: 'me' }, mechanic)).toEqual([3]);
    const all = await page({ status: 'all' }, mechanic);
    expect(all.items.map((item) => [item.number, item.client?.name ?? null])).toEqual([
      [6, 'Boris Test'],
      [3, 'Anna Test'],
      [1, null],
    ]);
    // A search by the client leaves out the history, whose client may be a previous owner.
    expect(await numbers({ status: 'all', query: 'anna' }, mechanic)).toEqual([3]);
    expect(await numbers({ status: 'all', query: '926125' }, mechanic)).toEqual([3]);
    // The vehicle and the number still find it.
    expect(await numbers({ status: 'all', query: VIN }, mechanic)).toEqual([3, 1]);
    expect(await numbers({ status: 'all', query: '1' }, mechanic)).toEqual([1]);
    expect(await numbers({ status: 'all', query: '4' }, mechanic)).toEqual([]);

    // The owner, with work_orders.read_all, lists every order with its client.
    expect(await numbers({ status: 'all' })).toEqual([6, 5, 4, 3, 2, 1]);
  });

  it("doesn't tell a mechanic, by the client filter, whose a vehicle's history was", async () => {
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });
    addOrder({ status: 'closed' });
    addOrder({ performerIds: [userId('mechanic')] });

    // The history shows without the filter, and its number finds it first.
    expect(await numbers({ status: 'all', vehicleId }, mechanic)).toEqual([2, 1]);
    expect(await numbers({ status: 'all', query: '1' }, mechanic)).toEqual([1]);
    // With the client's id, only the order they see with its client.
    expect(await numbers({ status: 'closed', vehicleId, clientId }, mechanic)).toEqual([]);
    expect(await numbers({ status: 'all', clientId }, mechanic)).toEqual([2]);
    expect(await numbers({ status: 'all', clientId, query: '1' }, mechanic)).toEqual([]);
    // The owner, who sees every order in full, finds both.
    expect(await numbers({ status: 'all', clientId, vehicleId })).toEqual([2, 1]);
    expect(await numbers({ status: 'all', clientId, query: '1' })).toEqual([1]);
  });

  it('lists no order of another workshop (criterion 32)', async () => {
    const otherWorkshop = addWorkshop(api.db, 'Other workshop');
    const theirClient = addClient(api.db, otherWorkshop, { name: 'Anna Test' });
    addWorkOrder(api.db, otherWorkshop, {
      clientId: theirClient,
      vehicleId: addVehicle(api.db, otherWorkshop, theirClient, { vin: VIN }),
      createdBy: await addUser(api.db, otherWorkshop, { login: 'someone' }),
    });

    expect(await numbers({ status: 'all' })).toEqual([]);
    expect(await numbers({ status: 'all', query: 'anna' })).toEqual([]);
    expect(await numbers({ status: 'all', query: '1' })).toEqual([]);
    expect(await numbers({ status: 'all', query: VIN })).toEqual([]);
  });
});
