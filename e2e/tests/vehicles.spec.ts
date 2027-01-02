import { fill, formatCalendarDate, formatReading, ru } from '@motoservice/i18n';
import type { Page, Response, TestInfo } from '@playwright/test';
import { expect, OWNER, test, TIME_ZONE } from '../fixtures.ts';
import {
  answerTo,
  comeBack,
  failListReads,
  heading,
  holdAnswers,
  loseAnswers,
  rowsArea,
  scan,
  scrollsSideways,
} from '../helpers.ts';

// The vehicles screens (docs/modules/vehicles.md, Web) on the shared server, which both widths use
// at once: every test names its clients and makes apart, and gives each vehicle a VIN of its own.

const text = ru.app.vehicles;
const form = ru.app.vehicles.form;
const dialog = ru.app.vehicles.readingDialog;

/** N in base 26, written with the letters a to z. */
function letters(n: number): string {
  let written = '';
  let rest = n;
  do {
    written = String.fromCharCode(97 + (rest % 26)) + written;
    rest = Math.floor(rest / 26);
  } while (rest > 0);
  return written;
}

/** Four letters at random. */
const fourLetters = () => letters(26 ** 3 + Math.floor(Math.random() * (26 ** 4 - 26 ** 3)));

/**
 * A client's name no other test, or run, gives one. Its tags are letters alone: the server looks
 * for 3 digits or more of a query in phones, VINs and plates too, where another test's must never
 * match.
 */
function uniqueName(testInfo: TestInfo, label: string): string {
  const tag = `${testInfo.project.name} ${letters(Date.now())} ${fourLetters()}`;
  return `E2E ${label} ${tag}`;
}

/** A make no other test, or run, gives a vehicle: one word of letters, for the search by make. */
function uniqueMake(): string {
  return `Moto${letters(Date.now())}${fourLetters()}`.toUpperCase();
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
  vehicle: { clientId: string; make: string; model?: string; vin?: string; color?: string },
): Promise<string> {
  const response = await page.request.post('/api/v1/vehicles', {
    headers: { 'idempotency-key': crypto.randomUUID() },
    data: { category: 'motorcycle', ...vehicle },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

/** The vehicle VEHICLE_ID as the server has it. */
async function vehicleOf(
  page: Page,
  vehicleId: string,
): Promise<{ color: string | null; version: number }> {
  const response = await page.request.get(`/api/v1/vehicles/${vehicleId}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as { color: string | null; version: number };
}

/** Saves the form that edits the vehicle VEHICLE_ID: the server's answer to the edit it sends. */
async function saveEdit(page: Page, vehicleId: string): Promise<Response> {
  const answered = answerTo(page, 'PATCH', `/api/v1/vehicles/${vehicleId}`);
  await page.getByRole('button', { name: form.save }).click();
  return answered;
}

/** Adds a mileage reading through the API, as the signed-in owner. */
async function addMileage(page: Page, vehicleId: string, value: number, takenOn: string) {
  const response = await page.request.post(`/api/v1/vehicles/${vehicleId}/readings`, {
    headers: { 'idempotency-key': crypto.randomUUID() },
    data: { type: 'mileage', value, takenOn },
  });
  expect(response.status()).toBe(201);
}

/** The readings of the vehicle VEHICLE_ID as the server has them, newest first. */
async function readingsOf(page: Page, vehicleId: string): Promise<{ value: number }[]> {
  const response = await page.request.get(`/api/v1/vehicles/${vehicleId}/readings`);
  expect(response.status()).toBe(200);
  return ((await response.json()) as { readings: { value: number }[] }).readings;
}

/** The vehicles the list's search finds for QUERY, through the API. */
async function searched(page: Page, query: string): Promise<unknown[]> {
  const response = await page.request.get(`/api/v1/vehicles?query=${encodeURIComponent(query)}`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { items: unknown[] }).items;
}

/** The reading dialog's value, labelled with the unit the reading takes. */
const valueLabel = (unit: 'km' | 'mi' | 'h') => fill(dialog.value, { unit: text.unitNames[unit] });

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
  const owner = uniqueName(testInfo, 'Vehicle owner');
  const clientId = await addClient(page, owner);
  const make = uniqueMake();
  const vin = uniqueVin();
  const plate = `${fourLetters()} 777`.toUpperCase();

  await page.goto(`/clients/${clientId}`);
  await expect(heading(page, owner)).toBeVisible();
  await page.getByRole('link', { name: ru.app.clients.card.addVehicle }).click();
  await expect(heading(page, form.createHeading)).toBeVisible();
  // The client whose card the form was opened from.
  await expect(page.getByLabel(form.client, { exact: true })).toHaveText(owner);
  expect(await scrollsSideways(page)).toBe(false);

  // Beside the client, only the make is needed: saving without it says so, sends nothing, and
  // takes the focus to it.
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(ru.app.form.required)).toBeVisible();
  await expect(page.getByLabel(form.make)).toBeFocused();

  await page.getByLabel(form.category).selectOption({ label: text.categories.scooter });
  await page.getByLabel(form.make).fill(make);
  await page.getByLabel(form.model).fill('CB500X');
  await page.getByLabel(form.year).fill('2021');
  // A wrong check digit is a warning, announced, which goes once the VIN is right; neither keeps
  // it unsaved.
  await page.getByLabel(form.vin).fill(withWrongCheckDigit(vin).toLowerCase());
  await expect(page.getByRole('status').filter({ hasText: form.vinCheckDigit })).toBeVisible();
  await page.getByLabel(form.vin).fill(`${vin.slice(0, 8)} ${vin.slice(8)}`.toLowerCase());
  await expect(page.getByText(form.vinCheckDigit)).toBeHidden();
  // A scanner ends a VIN with Enter, which saves nothing.
  await page.getByLabel(form.vin).press('Enter');
  await expect(page.getByRole('button', { name: form.save })).toBeEnabled();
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
  // The rows found so far stay, dimmed and busy, while a search runs: wait for the server's
  // answer to this one, and for the rows it found.
  const found = async (query: string) => {
    const answered = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === '/api/v1/vehicles' && url.searchParams.get('query') === query;
    });
    await search.fill(query);
    await answered;
    await expect(rowsArea(list)).toHaveAttribute('aria-busy', 'false');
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
  const first = uniqueName(testInfo, 'First owner');
  const second = uniqueName(testInfo, 'Second owner');
  const vin = uniqueVin();
  const make = uniqueMake();
  await addVehicle(page, { clientId: await addClient(page, first), make, vin });
  const secondId = await addClient(page, second);

  // The client the form is opened for can't be read at first: the form says so, rather than
  // opening without one.
  const client = (url: URL) => url.pathname === `/api/v1/clients/${secondId}`;
  await page.route(client, (route) => route.abort('failed'));
  await page.goto(`/vehicles/new?clientId=${secondId}`);
  await expect(page.getByText(form.clientLoadFailed)).toBeVisible();
  await page.unroute(client);
  await page.getByRole('button', { name: text.retry }).click();
  await expect(page.getByLabel(form.client, { exact: true })).toHaveText(second);
  await page.getByLabel(form.make).fill(make);
  await page.getByLabel(form.vin).fill(vin);
  await page.getByRole('button', { name: form.save }).click();

  const duplicates = page.getByRole('dialog', { name: text.duplicates.heading });
  await expect(duplicates).toContainText(make);
  await expect(duplicates).toContainText(first);
  expect(await scrollsSideways(page)).toBe(false);

  // Back to the form, nothing saved and nothing lost. Back has the focus, so that Enter pressed
  // again opens no card.
  const back = duplicates.getByRole('button', { name: text.duplicates.back });
  await expect(back).toBeFocused();
  await back.click();
  await expect(duplicates).toBeHidden();
  await expect(page.getByLabel(form.vin)).toHaveValue(vin);
  expect(await searched(page, vin)).toHaveLength(1);

  // Saved anyway. While it saves, the match can't be opened over the card the save opens.
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const createVehicle = (url: URL) => url.pathname === '/api/v1/vehicles';
  await page.route(createVehicle, async (route) => {
    if (route.request().method() === 'POST') await released;
    return route.continue();
  });
  await page.getByRole('button', { name: form.save }).click();
  await duplicates.getByRole('button', { name: text.duplicates.saveAnyway }).click();
  await expect(duplicates.getByRole('link', { name: text.duplicates.open })).toHaveCount(0);
  await expect(duplicates.getByText(text.duplicates.open)).toHaveAttribute('aria-disabled', 'true');
  release();

  await expect(heading(page, make)).toBeVisible();
  await page.unroute(createVehicle);
  await expect(page.getByRole('link', { name: second })).toBeVisible();
  expect(await searched(page, vin)).toHaveLength(2);
});

test('the new vehicle form keeps what was typed when its client can’t be read again', async ({
  page,
}, testInfo) => {
  const owner = uniqueName(testInfo, 'Form owner');
  const clientId = await addClient(page, owner);
  await page.goto(`/vehicles/new?clientId=${clientId}`);
  await expect(page.getByLabel(form.client, { exact: true })).toHaveText(owner);
  await page.getByLabel(form.make).fill('Typed make');
  await page.getByLabel(form.model).fill('Typed model');

  // The connection drops as the user comes back to the window, where the page reads again what it
  // shows.
  let reads = 0;
  const client = (url: URL) => url.pathname === `/api/v1/clients/${clientId}`;
  await page.route(client, (route) => {
    reads += 1;
    return route.abort('failed');
  });
  const session = (response: { url: () => string }) =>
    new URL(response.url()).pathname === '/api/v1/auth/session';
  const reread = page.waitForResponse(session);
  await comeBack(page);
  await reread;
  // Time for a read of the client and its one quick retry (main.tsx) to fail: nothing should show.
  await page.waitForTimeout(2_500);
  await expect(page.getByText(form.clientLoadFailed)).toHaveCount(0);
  await expect(page.getByLabel(form.make)).toHaveValue('Typed make');

  // Nor when the session ends and the user signs in again over the form, after which the page
  // reads all it shows again, the client too.
  await page.request.post('/api/v1/auth/sign-out');
  await comeBack(page);
  const again = page.getByRole('dialog', { name: ru.app.auth.sessionEnded.heading });
  await again.getByLabel(ru.app.auth.signIn.login).fill(OWNER.login);
  await again.getByLabel(ru.app.auth.signIn.password).fill(OWNER.password);
  reads = 0;
  await again.getByRole('button', { name: ru.app.auth.signIn.submit }).click();
  await expect(again).toHaveCount(0);
  await expect.poll(() => reads).toBe(2);
  // Time for the second failure to show: nothing should.
  await page.waitForTimeout(500);
  await expect(page.getByText(form.clientLoadFailed)).toHaveCount(0);
  await expect(page.getByLabel(form.client, { exact: true })).toHaveText(owner);
  await expect(page.getByLabel(form.make)).toHaveValue('Typed make');
  await expect(page.getByLabel(form.model)).toHaveValue('Typed model');
  await page.unroute(client);
});

test('readings go in order without a reason, and out of order only with one', async ({
  page,
}, testInfo) => {
  const make = uniqueMake();
  const vehicleId = await addVehicle(page, {
    clientId: await addClient(page, uniqueName(testInfo, 'Readings')),
    make,
  });
  await addMileage(page, vehicleId, 10_000, '2026-11-01');
  await addMileage(page, vehicleId, 12_345, '2026-12-01');

  await page.goto(`/vehicles/${vehicleId}`);
  await expect(heading(page, make)).toBeVisible();
  await expect(page.getByText(latest('mileage', 12_345, 'km', '2026-12-01'))).toBeVisible();

  const reading = page.getByRole('dialog', { name: dialog.heading });
  const open = async () => {
    await page.getByRole('button', { name: text.readings.add }).click();
    await expect(reading).toBeVisible();
    // Today in the workshop's time zone, unless the user says otherwise.
    await expect(reading.getByLabel(dialog.date)).toHaveValue(workshopToday());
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

  // Lower than the reading before it: the dialog says which, and asks why, in the field that
  // takes the focus.
  await open();
  await reading.getByLabel(valueLabel('km')).fill('12000');
  await reading.getByRole('button', { name: dialog.save }).click();
  const prompt = fill(dialog.lower, {
    reading: formatReading(12_345, 'km'),
    date: formatCalendarDate('2026-12-01'),
  });
  await expect(reading.getByText(prompt)).toBeVisible();
  await expect(reading.getByLabel(dialog.reason)).toBeFocused();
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
  await expect(page.getByText(latest('mileage', 12_000, 'km', workshopToday()))).toBeVisible();

  // Engine hours are a history of their own, in tenths of an hour.
  await open();
  await reading.getByLabel(text.readingTypes.engine_hours).check();
  await reading.getByLabel(valueLabel('h')).fill('50');
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading).toBeHidden();
  await expect(page.getByText(latest('engine_hours', 500, 'h', workshopToday()))).toBeVisible();

  // A date after today is refused before it is sent, and the date takes the focus.
  await open();
  await reading.getByLabel(valueLabel('km')).fill('13000');
  await reading.getByLabel(dialog.date).fill('2099-01-01');
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading.getByText(dialog.dateInFuture)).toBeVisible();
  await expect(reading.getByLabel(dialog.date)).toBeFocused();
  // So is one before the earliest model year.
  await reading.getByLabel(dialog.date).fill('1899-12-31');
  const tooEarly = fill(dialog.dateTooEarly, { date: formatCalendarDate('1900-01-01') });
  await expect(reading.getByText(tooEarly)).toBeVisible();
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading.getByText(tooEarly)).toBeVisible();
  await reading.getByRole('button', { name: dialog.cancel }).click();
  await expect(history.getByRole('listitem')).toHaveCount(5);
});

test('a save whose answer is lost keeps the input, says so, and saves once', async ({
  page,
}, testInfo) => {
  const owner = uniqueName(testInfo, 'Offline owner');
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

  // The server makes the vehicle, and its answer is lost; the duplicate check still answers.
  const createVehicle = (url: URL) => url.pathname === '/api/v1/vehicles';
  const answer = await loseAnswers(page, createVehicle, 'POST');
  await page.getByRole('button', { name: form.save }).click();

  // While it saves, what was sent can't change under it.
  await expect(page.getByRole('button', { name: form.saving })).toBeDisabled();
  await expect(page.getByLabel(form.make)).not.toBeEditable();
  await expect(page.getByLabel(form.vin)).not.toBeEditable();
  await expect(page.getByLabel(form.category)).toBeDisabled();
  await expect(page.getByRole('button', { name: form.clientChange })).toBeDisabled();
  answer();

  await expect(page.getByText(form.unreachable)).toBeVisible();
  await expect(heading(page, form.createHeading)).toBeVisible();
  await expect(page.getByLabel(form.client, { exact: true })).toHaveText(owner);
  await expect(page.getByLabel(form.make)).toHaveValue(make);
  await expect(page.getByLabel(form.notes)).toHaveValue('Synthetic notes');

  // The same input, even typed anew, sent again with the connection back, is the vehicle the
  // first try made: no second one, and no warning about itself.
  await page.getByLabel(form.notes).fill('Other notes');
  await page.getByLabel(form.notes).fill('Synthetic notes');
  await page.unroute(createVehicle);
  await page.getByRole('button', { name: form.save }).click();
  await expect(heading(page, make)).toBeVisible();
  expect(await searched(page, vin)).toHaveLength(1);
});

test('an edit whose answer is lost, sent again, is the edit it made', async ({
  page,
}, testInfo) => {
  const make = uniqueMake();
  const vehicleId = await addVehicle(page, {
    clientId: await addClient(page, uniqueName(testInfo, 'Lost edit')),
    make,
    color: 'Red',
  });
  await page.goto(`/vehicles/${vehicleId}/edit`);
  await expect(page.getByLabel(form.color)).toHaveValue('Red');
  await page.getByLabel(form.color).fill('Green');

  const card = (url: URL) => url.pathname === `/api/v1/vehicles/${vehicleId}`;
  const answer = await loseAnswers(page, card, 'PATCH');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByLabel(form.color)).not.toBeEditable();
  answer();
  await expect(page.getByText(form.unreachable)).toBeVisible();

  // The first try saved, so the version moved on: the retry is no conflict with itself.
  await page.unroute(card);
  await page.getByRole('button', { name: form.save }).click();
  await expect(heading(page, make)).toBeVisible();
  await expect(page.getByText('Green')).toBeVisible();
});

test('a reading whose answer is lost, sent again, is added once', async ({ page }, testInfo) => {
  const make = uniqueMake();
  const vehicleId = await addVehicle(page, {
    clientId: await addClient(page, uniqueName(testInfo, 'Lost reading')),
    make,
  });
  await addMileage(page, vehicleId, 10_000, '2026-11-01');
  await addMileage(page, vehicleId, 12_345, '2026-12-01');
  await page.goto(`/vehicles/${vehicleId}`);
  await expect(heading(page, make)).toBeVisible();

  // A reading lower than the one before it, with its reason.
  await page.getByRole('button', { name: text.readings.add }).click();
  const reading = page.getByRole('dialog', { name: dialog.heading });
  await reading.getByLabel(valueLabel('km')).fill('12000');
  await reading.getByRole('button', { name: dialog.save }).click();
  await reading.getByLabel(dialog.reason).fill('The odometer was replaced');

  // The server adds it, and its answer is lost.
  const readings = (url: URL) => url.pathname === `/api/v1/vehicles/${vehicleId}/readings`;
  const answer = await loseAnswers(page, readings, 'POST');
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading.getByRole('button', { name: dialog.saving })).toBeDisabled();
  await expect(reading.getByLabel(valueLabel('km'))).not.toBeEditable();
  await expect(reading.getByLabel(dialog.date)).not.toBeEditable();
  await expect(reading.getByLabel(dialog.reason)).not.toBeEditable();
  await expect(reading.getByLabel(text.readingTypes.engine_hours)).toBeDisabled();
  answer();
  await expect(reading.getByText(dialog.unreachable)).toBeVisible();
  await expect(reading.getByLabel(valueLabel('km'))).toHaveValue('12000');

  // The page reads the history again, as on coming back to the window: it now holds the reading,
  // which is in order beside itself, and the same input, sent again, is still that reading.
  await page.unroute(readings);
  const reread = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1/vehicles/${vehicleId}/readings` &&
      response.request().method() === 'GET',
  );
  await comeBack(page);
  await reread;
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading).toBeHidden();
  const history = page.getByRole('list', { name: text.readings.history });
  await expect(history.getByRole('listitem')).toHaveCount(3);
  expect((await readingsOf(page, vehicleId)).map((each) => each.value)).toEqual([
    12_000, 12_345, 10_000,
  ]);
});

test('a reading whose answer is lost shows on the card once the dialog closes', async ({
  page,
}, testInfo) => {
  const make = uniqueMake();
  const vehicleId = await addVehicle(page, {
    clientId: await addClient(page, uniqueName(testInfo, 'Lost and closed')),
    make,
  });
  await page.goto(`/vehicles/${vehicleId}`);
  await expect(heading(page, make)).toBeVisible();
  await expect(page.getByText(text.readings.none)).toBeVisible();

  await page.getByRole('button', { name: text.readings.add }).click();
  const reading = page.getByRole('dialog', { name: dialog.heading });
  await reading.getByLabel(valueLabel('km')).fill('4321');
  const readings = (url: URL) => url.pathname === `/api/v1/vehicles/${vehicleId}/readings`;
  const answer = await loseAnswers(page, readings, 'POST');
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading.getByRole('button', { name: dialog.saving })).toBeDisabled();
  answer();
  await expect(reading.getByText(dialog.unreachable)).toBeVisible();

  // The user gives up on it; the card reads the vehicle again, and shows what the server added.
  await page.unroute(readings);
  await reading.getByRole('button', { name: dialog.cancel }).click();
  await expect(reading).toBeHidden();
  await expect(page.getByText(latest('mileage', 4321, 'km', workshopToday()))).toBeVisible();
  const history = page.getByRole('list', { name: text.readings.history });
  await expect(history.getByRole('listitem')).toHaveCount(1);
});

test('a reading whose connection hangs gives up in time, and sent again is added once', async ({
  page,
}, testInfo) => {
  const make = uniqueMake();
  const vehicleId = await addVehicle(page, {
    clientId: await addClient(page, uniqueName(testInfo, 'Hung reading')),
    make,
  });
  // The page's clock is a fake one, which the test moves on past the save's timeout.
  await page.clock.install();
  await page.goto(`/vehicles/${vehicleId}`);
  await expect(heading(page, make)).toBeVisible();
  await expect(page.getByText(text.readings.none)).toBeVisible();

  // The server adds the reading, and its answer never comes: the connection hangs.
  await page.getByRole('button', { name: text.readings.add }).click();
  const reading = page.getByRole('dialog', { name: dialog.heading });
  await reading.getByLabel(valueLabel('km')).fill('5678');
  const readings = (url: URL) => url.pathname === `/api/v1/vehicles/${vehicleId}/readings`;
  const serverAnswered = await holdAnswers(page, readings, 'POST');
  const sent = page.waitForRequest(
    (request) => request.method() === 'POST' && readings(new URL(request.url())),
  );
  await reading.getByRole('button', { name: dialog.save }).click();
  const key = (await sent).headers()['idempotency-key'];
  expect(key).toMatch(/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/);
  await serverAnswered();
  expect((await readingsOf(page, vehicleId)).map((each) => each.value)).toEqual([5678]);
  await expect(reading.getByRole('button', { name: dialog.saving })).toBeDisabled();
  await expect(reading.getByRole('button', { name: dialog.cancel })).toBeDisabled();

  // Once the web client's timeout of 30 s has passed (REQUEST_TIMEOUT_MS in
  // apps/web/src/api/client.ts), the dialog gives up as on a lost connection, and keeps the input.
  await page.clock.fastForward(30_000);
  await expect(reading.getByText(dialog.unreachable)).toBeVisible();
  await expect(reading.getByRole('button', { name: dialog.cancel })).toBeEnabled();
  await expect(reading.getByLabel(valueLabel('km'))).toBeEditable();
  await expect(reading.getByLabel(valueLabel('km'))).toHaveValue('5678');

  // With the connection back, the same input, sent again with the same key, is the reading the
  // first try added.
  await page.unroute(readings);
  const retried = answerTo(page, 'POST', `/api/v1/vehicles/${vehicleId}/readings`);
  await reading.getByRole('button', { name: dialog.save }).click();
  expect((await retried).request().headers()['idempotency-key']).toBe(key);
  await expect(reading).toBeHidden();
  const history = page.getByRole('list', { name: text.readings.history });
  await expect(history.getByRole('listitem')).toHaveCount(1);
  expect((await readingsOf(page, vehicleId)).map((each) => each.value)).toEqual([5678]);
});

test('Back to another vehicle closes a dialog open on the card', async ({ page }, testInfo) => {
  const owner = await addClient(page, uniqueName(testInfo, 'Two vehicles'));
  const first = uniqueMake();
  const second = uniqueMake();
  const firstId = await addVehicle(page, { clientId: owner, make: first });
  const secondId = await addVehicle(page, { clientId: owner, make: second });

  // From the first vehicle's card to the second's, by a scan of its label.
  await page.goto(`/vehicles/${firstId}`);
  await expect(heading(page, first)).toBeVisible();
  await scan(page, `MS1:vehicle:${secondId}`);
  await expect(heading(page, second)).toBeVisible();

  // A reading half entered there doesn't go on over the first vehicle's card.
  await page.getByRole('button', { name: text.readings.add }).click();
  const reading = page.getByRole('dialog', { name: dialog.heading });
  await reading.getByLabel(valueLabel('km')).fill('4321');
  await page.goBack();
  await expect(heading(page, first)).toBeVisible();
  await expect(reading).toHaveCount(0);
  await expect(page.getByText(text.readings.none)).toBeVisible();
  expect(await readingsOf(page, firstId)).toEqual([]);
  expect(await readingsOf(page, secondId)).toEqual([]);
});

test('an edit over someone else’s change is refused, and the form reads the vehicle again', async ({
  page,
}, testInfo) => {
  const make = uniqueMake();
  const vehicleId = await addVehicle(page, {
    clientId: await addClient(page, uniqueName(testInfo, 'Conflict')),
    make,
    color: 'Red',
  });
  await page.goto(`/vehicles/${vehicleId}/edit`);
  await expect(page.getByLabel(form.color)).toHaveValue('Red');
  await page.getByLabel(form.color).fill('Blue');

  // Someone else changes the vehicle meanwhile.
  const { version } = await vehicleOf(page, vehicleId);
  const elsewhere = await page.request.patch(`/api/v1/vehicles/${vehicleId}`, {
    data: { version, notes: 'Changed elsewhere' },
  });
  expect(elsewhere.status()).toBe(200);

  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(form.conflict)).toBeVisible();

  // Reading it again fails: the form stays as it is, with what was typed.
  const card = (url: URL) => url.pathname === `/api/v1/vehicles/${vehicleId}`;
  await page.route(card, (route) =>
    route.request().method() === 'GET' ? route.abort('failed') : route.continue(),
  );
  await page.getByRole('button', { name: form.reload }).click();
  await expect(page.getByText(text.card.loadFailed)).toBeVisible();
  await expect(page.getByLabel(form.color)).toHaveValue('Blue');

  // Read again, the form starts over from the vehicle as it is now.
  await page.unroute(card);
  await page.getByRole('button', { name: form.reload }).click();
  await expect(page.getByLabel(form.notes)).toHaveValue('Changed elsewhere');
  await expect(page.getByLabel(form.color)).toHaveValue('Red');
  await expect(page.getByText(form.conflict)).toBeHidden();
  await page.getByLabel(form.color).fill('Blue');
  await page.getByRole('button', { name: form.save }).click();
  await expect(heading(page, make)).toBeVisible();
  await expect(page.getByText('Changed elsewhere')).toBeVisible();
  await expect(page.getByText('Blue')).toBeVisible();
});

test('the old colour typed back after a lost answer gets the conflict, and never says saved', async ({
  page,
}, testInfo) => {
  const make = uniqueMake();
  const vehicleId = await addVehicle(page, {
    clientId: await addClient(page, uniqueName(testInfo, 'Typed back')),
    make,
    color: 'Red',
  });
  await page.goto(`/vehicles/${vehicleId}/edit`);
  await expect(page.getByLabel(form.color)).toHaveValue('Red');

  // The server saves the new colour, and its answer is lost.
  await page.getByLabel(form.color).fill('Green');
  const card = (url: URL) => url.pathname === `/api/v1/vehicles/${vehicleId}`;
  const answer = await loseAnswers(page, card, 'PATCH');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByLabel(form.color)).not.toBeEditable();
  answer();
  await expect(page.getByText(form.unreachable)).toBeVisible();
  await page.unroute(card);
  expect(await vehicleOf(page, vehicleId)).toMatchObject({ color: 'Green', version: 2 });

  // The old colour typed back is no change from the vehicle the form read, but the server has
  // moved on: the save still asks it, with the version alone, and gets the conflict.
  await page.getByLabel(form.color).fill('Red');
  const refused = await saveEdit(page, vehicleId);
  expect(refused.status()).toBe(409);
  expect(refused.request().postDataJSON()).toEqual({ version: 1 });
  await expect(page.getByText(form.conflict)).toBeVisible();
  await expect(heading(page, form.editHeading)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(`/vehicles/${vehicleId}/edit`);

  // Read again, the form shows the colour the server has, and the old one can be saved anew.
  await page.getByRole('button', { name: form.reload }).click();
  await expect(page.getByLabel(form.color)).toHaveValue('Green');
  await expect(page.getByText(form.conflict)).toBeHidden();
  await page.getByLabel(form.color).fill('Red');
  await page.getByRole('button', { name: form.save }).click();
  await expect(heading(page, make)).toBeVisible();
  await expect(page.getByText('Red', { exact: true })).toBeVisible();
});

test('a save without changes still asks the server, and says saved only once it confirms', async ({
  page,
}, testInfo) => {
  const make = uniqueMake();
  const vehicleId = await addVehicle(page, {
    clientId: await addClient(page, uniqueName(testInfo, 'Unchanged')),
    make,
  });
  const edit = `/vehicles/${vehicleId}/edit`;

  // Nothing changed meanwhile: the server answers with the vehicle as it is, and the card opens.
  await page.goto(edit);
  await expect(page.getByLabel(form.make)).toHaveValue(make);
  const confirmed = await saveEdit(page, vehicleId);
  expect(confirmed.status()).toBe(200);
  expect(confirmed.request().postDataJSON()).toEqual({ version: 1 });
  await expect(heading(page, make)).toBeVisible();

  // Its answer lost, and the vehicle changed elsewhere meanwhile: sent again, the save meets that
  // change. It saved nothing of its own, so it never takes that change for its own.
  await page.goto(edit);
  await expect(page.getByLabel(form.make)).toHaveValue(make);
  const card = (url: URL) => url.pathname === `/api/v1/vehicles/${vehicleId}`;
  const answer = await loseAnswers(page, card, 'PATCH');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByLabel(form.make)).not.toBeEditable();
  answer();
  await expect(page.getByText(form.unreachable)).toBeVisible();
  await page.unroute(card);
  const elsewhere = await page.request.patch(`/api/v1/vehicles/${vehicleId}`, {
    data: { version: 1, notes: 'Changed elsewhere' },
  });
  expect(elsewhere.status()).toBe(200);
  const refused = await saveEdit(page, vehicleId);
  expect(refused.status()).toBe(409);
  expect(refused.request().postDataJSON()).toEqual({ version: 1 });
  await expect(page.getByText(form.conflict)).toBeVisible();
  await expect(heading(page, form.editHeading)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(edit);
  await page.getByRole('button', { name: form.reload }).click();
  await expect(page.getByLabel(form.notes)).toHaveValue('Changed elsewhere');

  // Archived elsewhere while the form is open: the save is refused, and the form says why.
  const archived = await page.request.post(`/api/v1/vehicles/${vehicleId}/archive`, {
    data: { version: 2 },
  });
  expect(archived.status()).toBe(200);
  const refusedArchived = await saveEdit(page, vehicleId);
  expect(refusedArchived.status()).toBe(422);
  expect(await refusedArchived.json()).toMatchObject({ error: { code: 'VEHICLE_ARCHIVED' } });
  expect(refusedArchived.request().postDataJSON()).toEqual({ version: 2 });
  await expect(page.getByText(form.archived)).toBeVisible();
  await expect(heading(page, form.editHeading)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(edit);
});

test('the mileage unit changes after mileage readings only with a reason', async ({
  page,
}, testInfo) => {
  const make = uniqueMake();
  const vehicleId = await addVehicle(page, {
    clientId: await addClient(page, uniqueName(testInfo, 'Unit')),
    make,
  });
  await addMileage(page, vehicleId, 10_000, '2026-11-01');
  await page.goto(`/vehicles/${vehicleId}/edit`);
  await expect(page.getByLabel(form.make)).toHaveValue(make);

  // The reason is asked for once the unit changes, and is needed.
  await expect(page.getByLabel(form.unitReason)).toHaveCount(0);
  await page.getByLabel(text.unitNames.mi, { exact: true }).check();
  await expect(page.getByText(form.unitReasonHint)).toBeVisible();
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(ru.app.form.required)).toBeVisible();
  await expect(page.getByLabel(form.unitReason)).toBeFocused();
  await page.getByLabel(form.unitReason).fill('Bought in the USA');
  await page.getByRole('button', { name: form.save }).click();

  // The reading before stays in kilometres; a new one is in miles, a history of its own.
  await expect(heading(page, make)).toBeVisible();
  const history = page.getByRole('list', { name: text.readings.history });
  await expect(history).toContainText(formatReading(10_000, 'km'));
  await page.getByRole('button', { name: text.readings.add }).click();
  const reading = page.getByRole('dialog', { name: dialog.heading });
  await reading.getByLabel(valueLabel('mi')).fill('7000');
  await reading.getByRole('button', { name: dialog.save }).click();
  await expect(reading).toBeHidden();
  await expect(page.getByText(latest('mileage', 7000, 'mi', workshopToday()))).toBeVisible();
});

test('an archived vehicle leaves the list and search, and comes back when restored', async ({
  page,
}, testInfo) => {
  const make = uniqueMake();
  const vehicleId = await addVehicle(page, {
    clientId: await addClient(page, uniqueName(testInfo, 'Archived')),
    make,
  });
  await page.goto(`/vehicles/${vehicleId}`);
  await expect(heading(page, make)).toBeVisible();

  await page.getByRole('button', { name: text.card.archive }).click();
  const confirm = page.getByRole('dialog', { name: text.archiveDialog.heading });
  await expect(confirm).toContainText(text.archiveDialog.body);
  await confirm.getByRole('button', { name: text.archiveDialog.confirm }).click();

  // Archived, the card offers only restoring it, and takes no readings.
  await expect(page.getByText(text.card.archived)).toBeVisible();
  await expect(page.getByRole('link', { name: text.card.edit })).toHaveCount(0);
  await expect(page.getByRole('button', { name: text.readings.add })).toHaveCount(0);
  const restore = page.getByRole('button', { name: text.card.restore });
  await expect(restore).toBeVisible();

  // Search leaves it out; the archive has it.
  await page.getByRole('link', { name: text.card.back }).click();
  await page.getByRole('searchbox', { name: text.search }).fill(make);
  await expect(page.getByText(text.notFound)).toBeVisible();
  await page.getByLabel(text.archive, { exact: true }).check();
  await page
    .getByRole('list', { name: text.listLabel })
    .getByRole('link', { name: new RegExp(make) })
    .click();

  await restore.click();
  await expect(page.getByText(text.card.archived)).toBeHidden();
  await expect(page.getByRole('link', { name: text.card.edit })).toBeVisible();
  await expect(page.getByRole('button', { name: text.readings.add })).toBeVisible();
});

test('a scanned VIN or label opens its vehicle, and an unknown VIN offers a new one', async ({
  page,
}, testInfo) => {
  const owner = await addClient(page, uniqueName(testInfo, 'Scanned'));
  const make = uniqueMake();
  const vin = uniqueVin();
  const vehicleId = await addVehicle(page, { clientId: owner, make, vin });

  await page.goto('/vehicles');
  await expect(heading(page, text.heading)).toBeVisible();
  await scan(page, vin);
  await expect(heading(page, make)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(`/vehicles/${vehicleId}`);

  await page.goto('/');
  await expect(heading(page, ru.app.sections.home)).toBeVisible();
  await scan(page, `MS1:vehicle:${vehicleId}`);
  await expect(heading(page, make)).toBeVisible();

  // On a form, a scan never drops what was typed: the match is offered instead.
  const result = page.getByRole('status', { name: ru.app.scan.heading });
  await page.goto('/vehicles/new');
  await expect(heading(page, form.createHeading)).toBeVisible();
  await page.getByLabel(form.make).fill('Typed make');
  await page.getByLabel(form.make).blur();
  await scan(page, vin);
  await expect(result).toContainText(make);
  await expect(heading(page, form.createHeading)).toBeVisible();
  await expect(page.getByLabel(form.make)).toHaveValue('Typed make');
  await result.getByRole('link', { name: ru.app.scan.open }).click();
  await expect(heading(page, make)).toBeVisible();

  // Nor over a dialog, such as a reading half entered on another vehicle's card. The banner is
  // behind the dialog, which keeps it from assistive technology until the dialog closes.
  const other = uniqueMake();
  await page.goto(`/vehicles/${await addVehicle(page, { clientId: owner, make: other })}`);
  await expect(heading(page, other)).toBeVisible();
  await page.getByRole('button', { name: text.readings.add }).click();
  const reading = page.getByRole('dialog', { name: dialog.heading });
  await reading.getByLabel(valueLabel('km')).fill('2500');
  await reading.getByLabel(text.readingTypes.mileage).focus();
  await scan(page, `MS1:vehicle:${vehicleId}`);
  const behind = page.getByRole('status', { name: ru.app.scan.heading, includeHidden: true });
  await expect(behind).toContainText(make);
  await expect(heading(page, other)).toBeVisible();
  await expect(reading).toBeVisible();
  await expect(reading.getByLabel(valueLabel('km'))).toHaveValue('2500');
  await reading.getByRole('button', { name: dialog.cancel }).click();
  await result.getByRole('link', { name: ru.app.scan.open }).click();
  await expect(heading(page, make)).toBeVisible();

  // A VIN no vehicle has: the page offers a new vehicle with it.
  const unknown = uniqueVin();
  await page.goto('/');
  await expect(heading(page, ru.app.sections.home)).toBeVisible();
  await scan(page, unknown);
  await expect(result).toContainText(ru.app.scan.noMatches);
  await result.getByRole('link', { name: ru.app.scan.addVehicle }).click();
  await expect(heading(page, form.createHeading)).toBeVisible();
  await expect(page.getByLabel(form.vin)).toHaveValue(unknown);
  await expect(result).toHaveCount(0);

  // But not over a form, which it would open anew, without what was typed.
  await page.getByLabel(form.make).fill('Typed make');
  await page.getByLabel(form.make).blur();
  await scan(page, uniqueVin());
  await expect(result).toContainText(ru.app.scan.noMatches);
  await expect(result.getByRole('link', { name: ru.app.scan.addVehicle })).toHaveCount(0);
  await expect(page.getByLabel(form.make)).toHaveValue('Typed make');
  await expect(page.getByLabel(form.vin)).toHaveValue(unknown);
});

test('the list keeps its rows when reading them again fails, says so, and reads them again on request', async ({
  page,
}, testInfo) => {
  const make = uniqueMake();
  await addVehicle(page, { clientId: await addClient(page, uniqueName(testInfo, 'Listed')), make });
  await page.goto(`/vehicles?q=${make}`);
  const list = page.getByRole('list', { name: text.listLabel });
  const row = list.getByRole('link', { name: new RegExp(make) });
  await expect(row).toBeVisible();

  // The list reads its rows again, as on coming back to the window, and the read fails.
  const listRead = (url: URL) => url.pathname === '/api/v1/vehicles';
  await failListReads(page, listRead);
  await comeBack(page);
  const notice = page.getByRole('group', { name: text.refreshFailed });
  await expect(notice.getByRole('alert')).toHaveText(text.refreshFailed);
  await expect(rowsArea(list)).toHaveAttribute('aria-busy', 'false');
  await expect(row).toBeVisible();

  // A retry from the keyboard reads them again, and takes the focus from the notice, which goes,
  // to the list.
  await page.unroute(listRead);
  const read = answerTo(page, 'GET', '/api/v1/vehicles');
  await notice.getByRole('button', { name: text.retry }).press('Enter');
  expect((await read).status()).toBe(200);
  await expect(notice).toBeHidden();
  await expect(list).toBeFocused();
  await expect(row).toBeVisible();

  // A list that found nothing is marked busy too, and dimmed, while it reads its rows again; and
  // says when that fails.
  await page.goto(`/vehicles?q=${uniqueMake()}`);
  const none = page.getByText(text.notFound);
  await expect(none).toBeVisible();
  const answer = await loseAnswers(page, listRead, 'GET');
  await comeBack(page);
  await expect(rowsArea(none)).toHaveAttribute('aria-busy', 'true');
  await expect(rowsArea(none)).not.toHaveCSS('opacity', '1');
  answer();
  await expect(notice).toBeVisible();
  await expect(rowsArea(none)).toHaveAttribute('aria-busy', 'false');
  await expect(rowsArea(none)).toHaveCSS('opacity', '1');
  await expect(none).toBeVisible();
});
