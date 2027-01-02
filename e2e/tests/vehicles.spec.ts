import { fill, formatCalendarDate, formatReading, ru } from '@motoservice/i18n';
import type { Page, TestInfo } from '@playwright/test';
import { expect, test, TIME_ZONE } from '../fixtures.ts';
import { heading, scan, scrollsSideways } from '../helpers.ts';

// The vehicles screens (docs/modules/vehicles.md, Web) on the shared server, which both widths use
// at once: every test names its clients and makes apart, and gives each vehicle a VIN of its own.

const text = ru.app.vehicles;
const form = ru.app.vehicles.form;
const dialog = ru.app.vehicles.readingDialog;

/** A tag no other test, or run, puts in a name. */
function uniqueTag(testInfo: TestInfo): string {
  return `${testInfo.project.name} ${Date.now().toString(36)} ${Math.random().toString(36).slice(2, 6)}`;
}

/** A make no other test, or run, gives a vehicle: one word, for the search by make. */
function uniqueMake(): string {
  return `E2E${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
}

/** The characters of a VIN: digits and Latin capitals without I, O and Q. */
const VIN_CHARACTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ0123456789';

/** What each character counts for in the check digit's sum (49 CFR 565.15). */
const VIN_VALUES: ReadonlyMap<string, number> = new Map([
  ...[...'0123456789'].map((digit, value) => [digit, value] as const),
  ...[...'ABCDEFGH'].map((letter, index) => [letter, index + 1] as const),
  ...[...'JKLMN'].map((letter, index) => [letter, index + 1] as const),
  ['P', 7],
  ['R', 9],
  ...[...'STUVWXYZ'].map((letter, index) => [letter, index + 2] as const),
]);

const VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];

/** A synthetic VIN no other test, or run, gives a vehicle, with a check digit that matches. */
function uniqueVin(): string {
  const characters = Array.from(
    { length: 17 },
    () => VIN_CHARACTERS[Math.floor(Math.random() * VIN_CHARACTERS.length)] ?? '0',
  );
  const sum = characters.reduce(
    (total, character, index) =>
      total + (VIN_VALUES.get(character) ?? 0) * (VIN_WEIGHTS[index] ?? 0),
    0,
  );
  characters[8] = sum % 11 === 10 ? 'X' : String(sum % 11);
  return characters.join('');
}

/** VIN with another check digit, which the form warns about. */
function withWrongCheckDigit(vin: string): string {
  const digit = vin[8] === '0' ? '1' : '0';
  return `${vin.slice(0, 8)}${digit}${vin.slice(9)}`;
}

/** Today in the workshop's time zone, YYYY-MM-DD, as the reading dialog starts from. */
function workshopToday(): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((each) => each.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Adds a client through the API, as the signed-in owner: its id. */
async function addClient(page: Page, name: string): Promise<string> {
  const response = await page.request.post('/api/v1/clients', {
    headers: { 'idempotency-key': crypto.randomUUID() },
    data: { type: 'individual', name },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

/** Adds a vehicle through the API, as the signed-in owner: its id. */
async function addVehicle(
  page: Page,
  vehicle: { clientId: string; make: string; model?: string; year?: number; vin?: string },
): Promise<string> {
  const response = await page.request.post('/api/v1/vehicles', {
    headers: { 'idempotency-key': crypto.randomUUID() },
    data: { category: 'motorcycle', ...vehicle },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

/** Adds a mileage reading through the API, as the signed-in owner. */
async function addMileage(page: Page, vehicleId: string, value: number, takenOn: string) {
  const response = await page.request.post(`/api/v1/vehicles/${vehicleId}/readings`, {
    headers: { 'idempotency-key': crypto.randomUUID() },
    data: { type: 'mileage', value, takenOn },
  });
  expect(response.status()).toBe(201);
}

/** The vehicles the list's search finds for QUERY, through the API. */
async function searched(page: Page, query: string): Promise<unknown[]> {
  const response = await page.request.get(`/api/v1/vehicles?query=${encodeURIComponent(query)}`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { items: unknown[] }).items;
}

/** The reading dialog's value, labelled with the unit the reading takes. */
const valueLabel = (unit: 'km' | 'h') => fill(dialog.value, { unit: text.unitNames[unit] });

/** What the card says of the newest reading of a type. */
function latest(type: 'mileage' | 'engine_hours', value: number, unit: string, date: string) {
  return fill(text.readings.latest, {
    type: text.readingTypes[type],
    value: formatReading(value, unit),
    date: formatCalendarDate(date),
  });
}

test('a vehicle is added from its client’s card, and found by its VIN, plate or make', async ({
  page,
}, testInfo) => {
  const owner = `E2E Vehicle owner ${uniqueTag(testInfo)}`;
  const clientId = await addClient(page, owner);
  const make = uniqueMake();
  const vin = uniqueVin();
  const plate = `${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')} AB 77`;

  await page.goto(`/clients/${clientId}`);
  await expect(heading(page, owner)).toBeVisible();
  await page.getByRole('link', { name: ru.app.clients.card.addVehicle }).click();
  await expect(heading(page, form.createHeading)).toBeVisible();
  // The client whose card the form was opened from.
  await expect(page.getByLabel(form.client, { exact: true })).toHaveText(owner);
  expect(await scrollsSideways(page)).toBe(false);

  // Beside the client, only the make is needed: saving without it says so, and sends nothing.
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(ru.app.form.required)).toBeVisible();

  await page.getByLabel(form.category).selectOption({ label: text.categories.scooter });
  await page.getByLabel(form.make).fill(make);
  await page.getByLabel(form.model).fill('CB500X');
  await page.getByLabel(form.year).fill('2021');
  // A wrong check digit is a warning, which goes once the VIN is right; neither keeps it unsaved.
  await page.getByLabel(form.vin).fill(withWrongCheckDigit(vin).toLowerCase());
  await expect(page.getByText(form.vinCheckDigit)).toBeVisible();
  await page.getByLabel(form.vin).fill(`${vin.slice(0, 8)} ${vin.slice(8)}`.toLowerCase());
  await expect(page.getByText(form.vinCheckDigit)).toBeHidden();
  await page.getByLabel(form.registration).fill(plate);
  await page.getByLabel(form.engineCc).fill('471');
  await page.getByRole('button', { name: form.save }).click();

  // The card, once the server has saved it, with the client as a link to theirs.
  const title = fill(text.titleWithYear, { title: `${make} CB500X`, year: 2021 });
  await expect(heading(page, title)).toBeVisible();
  await expect(page.getByText(text.categories.scooter)).toBeVisible();
  await expect(page.getByText(`${vin.slice(0, 8)} ${vin.slice(8)}`)).toBeVisible();
  await expect(page.getByText(plate)).toBeVisible();
  await expect(page.getByText(fill(text.engineCcValue, { value: '471' }))).toBeVisible();
  await expect(page.getByText(text.readings.none)).toBeVisible();
  expect(await scrollsSideways(page)).toBe(false);

  // On the client's card, the vehicle is a link to its own.
  await page.getByRole('link', { name: owner }).click();
  await expect(heading(page, owner)).toBeVisible();
  await page.getByRole('link', { name: new RegExp(title) }).click();
  await expect(heading(page, title)).toBeVisible();

  await page.getByRole('link', { name: text.card.back }).click();
  const search = page.getByRole('searchbox', { name: text.search });
  const list = page.getByRole('list', { name: text.listLabel });
  // The rows found so far stay while a search runs: wait for the server's answer to this one.
  const found = async (query: string) => {
    const answered = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === '/api/v1/vehicles' && url.searchParams.get('query') === query;
    });
    await search.fill(query);
    await answered;
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list.getByRole('link', { name: new RegExp(make) })).toBeVisible();
  };
  // By the end of the VIN, by the plate without its spaces, and by the make in lowercase.
  await found(vin.slice(-8).toLowerCase());
  await found(plate.replaceAll(' ', '').toLowerCase());
  await found(make.toLowerCase());
  await expect(list).toContainText(owner);
  expect(await scrollsSideways(page)).toBe(false);
});

test('a VIN another vehicle has is a warning, saved only if chosen', async ({ page }, testInfo) => {
  const first = `E2E First owner ${uniqueTag(testInfo)}`;
  const second = `E2E Second owner ${uniqueTag(testInfo)}`;
  const vin = uniqueVin();
  const make = uniqueMake();
  await addVehicle(page, { clientId: await addClient(page, first), make, vin });
  const secondId = await addClient(page, second);

  await page.goto(`/vehicles/new?clientId=${secondId}`);
  await expect(page.getByLabel(form.client, { exact: true })).toHaveText(second);
  await page.getByLabel(form.make).fill(make);
  await page.getByLabel(form.vin).fill(vin);
  await page.getByRole('button', { name: form.save }).click();

  const duplicates = page.getByRole('dialog', { name: text.duplicates.heading });
  await expect(duplicates).toContainText(make);
  await expect(duplicates).toContainText(first);
  expect(await scrollsSideways(page)).toBe(false);

  // Back to the form, nothing saved and nothing lost; then saved anyway.
  await duplicates.getByRole('button', { name: text.duplicates.back }).click();
  await expect(duplicates).toBeHidden();
  await expect(page.getByLabel(form.vin)).toHaveValue(vin);
  await page.getByRole('button', { name: form.save }).click();
  await duplicates.getByRole('button', { name: text.duplicates.saveAnyway }).click();
  await expect(heading(page, make)).toBeVisible();
  await expect(page.getByRole('link', { name: second })).toBeVisible();
  expect(await searched(page, vin)).toHaveLength(2);
});

test('readings go in order without a reason, and out of order only with one', async ({
  page,
}, testInfo) => {
  const make = uniqueMake();
  const vehicleId = await addVehicle(page, {
    clientId: await addClient(page, `E2E Readings ${uniqueTag(testInfo)}`),
    make,
  });
  await addMileage(page, vehicleId, 10_000, '2026-11-01');
  await addMileage(page, vehicleId, 12_345, '2026-12-01');
  const today = workshopToday();

  await page.goto(`/vehicles/${vehicleId}`);
  await expect(heading(page, make)).toBeVisible();
  await expect(page.getByText(latest('mileage', 12_345, 'km', '2026-12-01'))).toBeVisible();

  const reading = page.getByRole('dialog', { name: dialog.heading });
  const open = async () => {
    await page.getByRole('button', { name: text.readings.add }).click();
    await expect(reading).toBeVisible();
    // Today in the workshop's time zone, unless the user says otherwise.
    await expect(reading.getByLabel(dialog.date)).toHaveValue(today);
  };

  // Between the two it fits, so it needs no reason.
  await open();
  expect(await scrollsSideways(page)).toBe(false);
  await reading.getByLabel(valueLabel('km')).fill('11 000');
  await reading.getByLabel(dialog.date).fill('2026-11-15');
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading).toBeHidden();
  const history = page.getByRole('list', { name: text.readings.history });
  await expect(history.getByRole('listitem')).toHaveCount(3);
  // The newest is still the one dated last.
  await expect(page.getByText(latest('mileage', 12_345, 'km', '2026-12-01'))).toBeVisible();

  // Lower than the reading before it: the dialog says which, and asks why.
  await open();
  await reading.getByLabel(valueLabel('km')).fill('12000');
  await reading.getByRole('button', { name: dialog.save }).click();
  const prompt = fill(dialog.lower, {
    reading: formatReading(12_345, 'km'),
    date: formatCalendarDate('2026-12-01'),
  });
  await expect(reading.getByText(prompt)).toBeVisible();
  await expect(reading.getByLabel(dialog.reason)).toBeVisible();
  // Not without the reason.
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading.getByText(ru.app.form.required)).toBeVisible();
  await reading.getByLabel(dialog.reason).fill('The odometer was replaced');
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading).toBeHidden();
  await expect(history.getByRole('listitem')).toHaveCount(4);
  await expect(history).toContainText(
    fill(text.readings.reason, { reason: 'The odometer was replaced' }),
  );
  await expect(page.getByText(latest('mileage', 12_000, 'km', today))).toBeVisible();

  // Engine hours are a history of their own, in tenths of an hour.
  await open();
  await reading.getByLabel(text.readingTypes.engine_hours).check();
  await reading.getByLabel(valueLabel('h')).fill('50');
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading).toBeHidden();
  await expect(page.getByText(latest('engine_hours', 500, 'h', today))).toBeVisible();

  // A date after today is refused before it is sent.
  await open();
  await reading.getByLabel(valueLabel('km')).fill('13000');
  await reading.getByLabel(dialog.date).fill('2099-01-01');
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading.getByText(dialog.dateInFuture)).toBeVisible();
  // So is one before the earliest model year.
  await reading.getByLabel(dialog.date).fill('1899-12-31');
  const tooEarly = fill(dialog.dateTooEarly, { date: formatCalendarDate('1900-01-01') });
  await expect(reading.getByText(tooEarly)).toBeVisible();
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading.getByText(tooEarly)).toBeVisible();
  await reading.getByRole('button', { name: dialog.cancel }).click();
  await expect(history.getByRole('listitem')).toHaveCount(5);
});

test('a save that never reaches the server keeps the input and says nothing was saved', async ({
  page,
}, testInfo) => {
  const owner = `E2E Offline owner ${uniqueTag(testInfo)}`;
  await addClient(page, owner);
  const make = uniqueMake();
  const vin = uniqueVin();

  // The form, opened from the list, with the client picked by a search.
  await page.goto('/vehicles');
  await expect(heading(page, text.heading)).toBeVisible();
  await page.getByRole('link', { name: text.create }).click();
  await expect(heading(page, form.createHeading)).toBeVisible();
  await page.getByLabel(form.client, { exact: true }).fill(owner);
  await page
    .getByRole('list', { name: form.clientResults })
    .getByRole('button', { name: owner })
    .click();
  await expect(page.getByLabel(form.client, { exact: true })).toHaveText(owner);
  await page.getByLabel(form.make).fill(make);
  await page.getByLabel(form.vin).fill(vin);
  await page.getByLabel(form.notes).fill('Synthetic notes');

  // The create fails as a dropped connection does; the duplicate check still answers.
  const createVehicle = (url: URL) => url.pathname === '/api/v1/vehicles';
  await page.route(createVehicle, (route) =>
    route.request().method() === 'POST' ? route.abort('failed') : route.continue(),
  );
  await page.getByRole('button', { name: form.save }).click();

  await expect(page.getByText(form.unreachable)).toBeVisible();
  await expect(heading(page, form.createHeading)).toBeVisible();
  await expect(page.getByLabel(form.client, { exact: true })).toHaveText(owner);
  await expect(page.getByLabel(form.make)).toHaveValue(make);
  await expect(page.getByLabel(form.notes)).toHaveValue('Synthetic notes');

  // With the connection back, the same input saves, once.
  await page.unroute(createVehicle);
  await page.getByRole('button', { name: form.save }).click();
  await expect(heading(page, make)).toBeVisible();
  expect(await searched(page, vin)).toHaveLength(1);

  // The reading dialog, likewise.
  const readings = (url: URL) => url.pathname.endsWith('/readings');
  await page.route(readings, (route) =>
    route.request().method() === 'POST' ? route.abort('failed') : route.continue(),
  );
  await page.getByRole('button', { name: text.readings.add }).click();
  const reading = page.getByRole('dialog', { name: dialog.heading });
  await reading.getByLabel(valueLabel('km')).fill('2500');
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading.getByText(dialog.unreachable)).toBeVisible();
  await expect(reading.getByLabel(valueLabel('km'))).toHaveValue('2500');

  await page.unroute(readings);
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading).toBeHidden();
  const history = page.getByRole('list', { name: text.readings.history });
  await expect(history.getByRole('listitem')).toHaveCount(1);
  await expect(page.getByText(latest('mileage', 2500, 'km', workshopToday()))).toBeVisible();
});

test('a scanned VIN or label opens its vehicle, and an unknown VIN offers a new one', async ({
  page,
}, testInfo) => {
  const make = uniqueMake();
  const vin = uniqueVin();
  const vehicleId = await addVehicle(page, {
    clientId: await addClient(page, `E2E Scanned ${uniqueTag(testInfo)}`),
    make,
    vin,
  });

  await page.goto('/vehicles');
  await expect(heading(page, text.heading)).toBeVisible();
  await scan(page, vin);
  await expect(heading(page, make)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(`/vehicles/${vehicleId}`);

  await page.goto('/');
  await expect(heading(page, ru.app.sections.home)).toBeVisible();
  await scan(page, `MS1:vehicle:${vehicleId}`);
  await expect(heading(page, make)).toBeVisible();

  // A VIN no vehicle has: the page offers a new vehicle with it.
  const unknown = uniqueVin();
  await page.goto('/');
  await expect(heading(page, ru.app.sections.home)).toBeVisible();
  await scan(page, unknown);
  const result = page.getByRole('status', { name: ru.app.scan.heading });
  await expect(result).toContainText(ru.app.scan.noMatches);
  await result.getByRole('link', { name: ru.app.scan.addVehicle }).click();
  await expect(heading(page, form.createHeading)).toBeVisible();
  await expect(page.getByLabel(form.vin)).toHaveValue(unknown);
  await expect(result).toHaveCount(0);
});
