import { fill, formatMoney, ru } from '@motoservice/i18n';
import type { Page, Response, TestInfo } from '@playwright/test';
import { expect, test } from '../fixtures.ts';
import {
  answerTo,
  comeBack,
  failListReads,
  heading,
  loseAnswers,
  rowsArea,
  scan,
  scrollsSideways,
} from '../helpers.ts';

// The price list screens (docs/modules/services.md, Web) on the shared server, which both widths
// use at once: every test names its services and categories apart, and finds them by those names.

const text = ru.app.services;
const form = ru.app.services.form;
const card = ru.app.services.card;
const archiveDialog = ru.app.services.archiveDialog;

/** An amount in minor units, as the i18n formatter takes it. */
type Money = Parameters<typeof formatMoney>[0];

/** The highest price, in kopecks: 99 999 999,99 ₽ (packages/domain, SERVICE_PRICE_MAX). */
const PRICE_MAX = 9_999_999_999;

/** Tailwind's sm breakpoint, below which a row of the list is a card. */
const stacked = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 640;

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
 * A word no other test, or run, puts in a service's name or category, for the search to find.
 * Letters alone, as the clients' and vehicles' tests tag theirs.
 */
function uniqueWord(testInfo: TestInfo): string {
  return `${testInfo.project.name}${letters(Date.now())}${fourLetters()}`;
}

/** A price with its unit in short, as the list shows it. */
function priceWithUnit(price: number, unit: keyof typeof text.unitShort): string {
  return fill(text.priceWithUnit, {
    price: formatMoney(price as Money, 'RUB'),
    unit: text.unitShort[unit],
  });
}

interface ServiceInput {
  name: string;
  category?: string;
  price: number;
  unit: 'service' | 'hour' | 'piece' | 'set';
  description?: string;
}

/** Adds a service through the API, as the signed-in owner: its id. */
async function addService(page: Page, service: ServiceInput): Promise<string> {
  const response = await page.request.post('/api/v1/services', {
    headers: { 'idempotency-key': crypto.randomUUID() },
    data: service,
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

interface StoredService {
  name: string;
  category: string | null;
  description: string | null;
  price: number;
  unit: string;
  archivedAt: number | null;
  version: number;
}

/** The service SERVICE_ID as the server has it. */
async function serviceOf(page: Page, serviceId: string): Promise<StoredService> {
  const response = await page.request.get(`/api/v1/services/${serviceId}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as StoredService;
}

/** Changes the service SERVICE_ID through the API, as someone else would while its page is open. */
async function changeService(
  page: Page,
  serviceId: string,
  changes: Partial<ServiceInput>,
): Promise<void> {
  const { version } = await serviceOf(page, serviceId);
  const response = await page.request.patch(`/api/v1/services/${serviceId}`, {
    data: { version, ...changes },
  });
  expect(response.status()).toBe(200);
}

/** Archives the service SERVICE_ID through the API, as the signed-in owner. */
async function archiveService(page: Page, serviceId: string): Promise<void> {
  const { version } = await serviceOf(page, serviceId);
  const response = await page.request.post(`/api/v1/services/${serviceId}/archive`, {
    data: { version },
  });
  expect(response.status()).toBe(200);
}

/** The active services named exactly NAME, with their categories. */
async function servicesNamed(page: Page, name: string): Promise<(string | null)[]> {
  const response = await page.request.get(`/api/v1/services?query=${encodeURIComponent(name)}`);
  expect(response.status()).toBe(200);
  const { items } = (await response.json()) as {
    items: { name: string; category: string | null }[];
  };
  return items.filter((item) => item.name === name).map((item) => item.category);
}

/** The id of the service whose page is open. */
const openServiceId = (page: Page): string => new URL(page.url()).pathname.split('/').at(-1) ?? '';

/** Saves the form on the page of the service SERVICE_ID: the server's answer to the edit it sends. */
async function saveEdit(page: Page, serviceId: string): Promise<Response> {
  const answered = answerTo(page, 'PATCH', `/api/v1/services/${serviceId}`);
  await page.getByRole('button', { name: form.save }).click();
  return answered;
}

/** The list's requests for its rows, the first page and any after it. */
const listRead = (url: URL): boolean => url.pathname === '/api/v1/services';

/**
 * Does ACT, then waits for the server's answer to the list's request whose parameters MATCH, and
 * for the rows it found: the rows found before stay, dimmed and busy, until it answers.
 */
async function listed(
  page: Page,
  match: (parameters: URLSearchParams) => boolean,
  act: () => Promise<void>,
): Promise<void> {
  const answered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === '/api/v1/services' &&
      response.request().method() === 'GET' &&
      match(url.searchParams)
    );
  });
  await act();
  await answered;
  await expect(rowsArea(page.getByRole('list', { name: text.listLabel }))).toHaveAttribute(
    'aria-busy',
    'false',
  );
}

test('a service is added, found by name and category, repriced, archived and restored', async ({
  page,
}, testInfo) => {
  const nameWord = uniqueWord(testInfo);
  const categoryWord = uniqueWord(testInfo);
  const name = `E2E Oil change ${nameWord}`;
  const category = `E2E Upkeep ${categoryWord}`;

  // Settings has the price list.
  await page.goto('/settings');
  await page.getByRole('link', { name: ru.app.settings.services }).click();
  await expect(heading(page, text.heading)).toBeVisible();
  await page.getByRole('link', { name: text.create }).click();
  await expect(heading(page, form.createHeading)).toBeVisible();
  expect(await scrollsSideways(page)).toBe(false);

  // A new service is for the job as a whole, unless the user says otherwise. The name and the
  // price are needed: saving without them says so, sends nothing, and takes the focus to the
  // first field that says so, whichever that is.
  await expect(page.getByLabel(form.unit)).toHaveValue('service');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(ru.app.form.required)).toHaveCount(2);
  await expect(page.getByLabel(form.name)).toBeFocused();
  await page.getByLabel(form.name).fill(name);
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(ru.app.form.required)).toHaveCount(1);
  await expect(page.getByLabel(form.price)).toBeFocused();

  await page.getByLabel(form.category).fill(category);
  await page.getByLabel(form.price).fill('1 500');
  await page.getByLabel(form.unit).selectOption({ label: text.unitNames.hour });
  await page.getByLabel(form.description).fill('Synthetic description');
  await page.getByRole('button', { name: form.save }).click();

  // The service's page, once the server has saved it, with what was saved.
  await expect(heading(page, name)).toBeVisible();
  const serviceId = openServiceId(page);
  await expect(page.getByLabel(form.category)).toHaveValue(category);
  await expect(page.getByLabel(form.price)).toHaveValue('1500,00');
  await expect(page.getByLabel(form.unit)).toHaveValue('hour');
  await expect(page.getByLabel(form.description)).toHaveValue('Synthetic description');

  // Back leads to the list, not to the form.
  await page.goBack();
  await expect(heading(page, text.heading)).toBeVisible();
  const search = page.getByRole('searchbox', { name: text.search });
  const list = page.getByRole('list', { name: text.listLabel });
  const row = list.getByRole('link', { name: new RegExp(name) });
  const found = async (query: string) => {
    await listed(
      page,
      (parameters) => parameters.get('query') === query,
      () => search.fill(query),
    );
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(row).toBeVisible();
  };
  // By words of its name, in another case; by its category alone; and by a word of each.
  await found(`OIL ${nameWord.toUpperCase()}`);
  await found(`upkeep ${categoryWord}`);
  await found(`${categoryWord} ${nameWord}`);
  await expect(row).toContainText(category);
  await expect(row).toContainText(priceWithUnit(150_000, 'hour'));
  expect(await scrollsSideways(page)).toBe(false);

  // The search stays in the address, for Back from the service's page.
  await row.click();
  await expect(heading(page, name)).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue(`${categoryWord} ${nameWord}`);

  // The category filter, without the search: only the services of that category.
  await listed(
    page,
    (parameters) => !parameters.has('query'),
    () => search.fill(''),
  );
  await listed(
    page,
    (parameters) => parameters.get('category') === category && !parameters.has('query'),
    async () => {
      await page.getByLabel(text.categoryFilter).selectOption({ label: category });
    },
  );
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(row).toBeVisible();

  // A new price, saved, and said to be saved until something is typed again: in the status line
  // that was there before, which a screen reader announces as its text changes, with the focus
  // back on the button, which saving disabled.
  await row.click();
  await expect(heading(page, name)).toBeVisible();
  const status = page.locator('form').getByRole('status');
  const statusLine = await status.elementHandle();
  await page.getByLabel(form.price).fill('1800');
  const save = page.getByRole('button', { name: form.save });
  await save.click();
  await expect(status).toHaveText(form.saved);
  expect(await statusLine.evaluate((line) => line.isConnected)).toBe(true);
  await expect(save).toBeFocused();
  await expect(page.getByLabel(form.price)).toHaveValue('1800,00');
  expect((await serviceOf(page, serviceId)).price).toBe(180_000);
  await page.getByLabel(form.description).fill('Synthetic description, longer');
  await expect(page.getByText(form.saved)).toBeHidden();

  // Typed back, and sent by Enter, it changes nothing: the server says so, and the focus stays.
  await page.getByLabel(form.description).fill('Synthetic description');
  await page.getByLabel(form.price).press('Enter');
  await expect(status).toHaveText(form.saved);
  await expect(page.getByLabel(form.price)).toBeFocused();

  // Archived, after the question, its page offers only restoring it, and shows it read-only.
  await page.getByRole('button', { name: card.archive, exact: true }).click();
  const confirm = page.getByRole('dialog', { name: archiveDialog.heading });
  await expect(confirm).toContainText(archiveDialog.body);
  await confirm.getByRole('button', { name: archiveDialog.confirm }).click();
  await expect(page.getByText(card.archived)).toBeVisible();
  await expect(page.getByRole('button', { name: form.save })).toHaveCount(0);
  await expect(page.getByRole('button', { name: card.archive, exact: true })).toHaveCount(0);
  await expect(page.getByLabel(form.name)).not.toBeEditable();
  await expect(page.getByLabel(form.price)).toHaveValue(formatMoney(180_000 as Money, 'RUB'));
  await expect(page.getByLabel(form.unit)).toHaveValue(text.unitNames.hour);
  const restore = page.getByRole('button', { name: card.restore });
  await expect(restore).toBeVisible();

  // The search leaves it out; the archive has it.
  await page.getByRole('link', { name: card.back }).click();
  await search.fill(nameWord);
  await expect(page.getByText(text.notFound)).toBeVisible();
  await page.getByLabel(text.archive, { exact: true }).check();
  await row.click();

  // Restored, it is a service to edit again.
  await restore.click();
  await expect(page.getByText(card.archived)).toBeHidden();
  await expect(page.getByRole('button', { name: form.save })).toBeVisible();
  await expect(page.getByLabel(form.name)).toBeEditable();
  expect((await serviceOf(page, serviceId)).archivedAt).toBeNull();
});

test('a name an active service has in its category is refused, and saved in another', async ({
  page,
}, testInfo) => {
  const word = uniqueWord(testInfo);
  const name = `E2E Chain swap ${word}`;
  const engines = `E2E Engines ${word}`;
  const scooters = `E2E Scooters ${word}`;
  await addService(page, { name, category: engines, price: 100_000, unit: 'service' });

  await page.goto('/settings/services/new');
  await expect(heading(page, form.createHeading)).toBeVisible();
  // The form suggests the categories in use.
  await expect(page.locator(`datalist option[value="${engines}"]`)).toHaveCount(1);

  // The same name, in the same category written in another case: refused, and nothing saved.
  await page.getByLabel(form.name).fill(name);
  await page.getByLabel(form.category).fill(engines.toLowerCase());
  await page.getByLabel(form.price).fill('1200');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(form.nameTaken)).toBeVisible();
  await expect(heading(page, form.createHeading)).toBeVisible();
  expect(await servicesNamed(page, name)).toEqual([engines]);
  // The field says so to a screen reader too: it is invalid, the message describes it, and it
  // has the focus.
  await expect(page.getByLabel(form.name)).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel(form.name)).toHaveAccessibleDescription(form.nameTaken);
  await expect(page.getByLabel(form.name)).toBeFocused();

  // In another category, the same name is another service.
  await page.getByLabel(form.category).fill(scooters);
  await expect(page.getByText(form.nameTaken)).toBeHidden();
  await page.getByRole('button', { name: form.save }).click();
  await expect(heading(page, name)).toBeVisible();
  expect((await servicesNamed(page, name)).sort()).toEqual([engines, scooters]);

  // Nor may an edit move it into the category where the name is taken.
  await page.getByLabel(form.category).fill(engines);
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(form.nameTaken)).toBeVisible();
  expect((await servicesNamed(page, name)).sort()).toEqual([engines, scooters]);
});

test('restoring a service whose name an active one took meanwhile says so', async ({
  page,
}, testInfo) => {
  const word = uniqueWord(testInfo);
  const name = `E2E Tyre fitting ${word}`;
  const category = `E2E Tyres ${word}`;
  const archivedId = await addService(page, { name, category, price: 200_000, unit: 'set' });
  await archiveService(page, archivedId);
  // Once it is archived, its name is free for a new service in its category.
  await addService(page, { name, category, price: 250_000, unit: 'set' });

  await page.goto(`/settings/services/${archivedId}`);
  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByText(card.archived)).toBeVisible();
  await page.getByRole('button', { name: card.restore }).click();
  await expect(page.getByText(card.restoreTaken)).toBeVisible();
  await expect(page.getByText(card.archived)).toBeVisible();
  expect((await serviceOf(page, archivedId)).archivedAt).not.toBeNull();
});

test('a new service whose answer is lost keeps the input, says so, and is saved once', async ({
  page,
}, testInfo) => {
  const name = `E2E Lost answer ${uniqueWord(testInfo)}`;
  await page.goto('/settings/services/new');
  await expect(heading(page, form.createHeading)).toBeVisible();
  await page.getByLabel(form.name).fill(name);
  await page.getByLabel(form.price).fill('750,50');
  await page.getByLabel(form.unit).selectOption({ label: text.unitNames.piece });

  // The server makes the service, and its answer is lost.
  const createService = (url: URL) => url.pathname === '/api/v1/services';
  const answer = await loseAnswers(page, createService, 'POST');
  await page.getByRole('button', { name: form.save }).click();

  // While it saves, what was sent can't change under it.
  await expect(page.getByRole('button', { name: form.saving })).toBeDisabled();
  await expect(page.getByLabel(form.name)).not.toBeEditable();
  await expect(page.getByLabel(form.category)).not.toBeEditable();
  await expect(page.getByLabel(form.price)).not.toBeEditable();
  await expect(page.getByLabel(form.unit)).toBeDisabled();
  await expect(page.getByLabel(form.description)).not.toBeEditable();
  answer();

  await expect(page.getByText(form.unreachable)).toBeVisible();
  await expect(page.getByText(form.saved)).toHaveCount(0);
  await expect(heading(page, form.createHeading)).toBeVisible();
  await expect(page.getByLabel(form.name)).toHaveValue(name);
  await expect(page.getByLabel(form.price)).toHaveValue('750,50');
  await expect(page.getByLabel(form.unit)).toHaveValue('piece');

  // The same input, even typed anew, sent again with the connection back, is the service the
  // first try made: no second one.
  await page.getByLabel(form.price).fill('750.5');
  await page.unroute(createService);
  await page.getByRole('button', { name: form.save }).click();
  await expect(heading(page, name)).toBeVisible();
  expect(await servicesNamed(page, name)).toEqual([null]);
  expect((await serviceOf(page, openServiceId(page))).price).toBe(75_050);
});

test('a new service a proxy’s error answered once the server made it is saved once', async ({
  page,
}, testInfo) => {
  const name = `E2E Bad gateway ${uniqueWord(testInfo)}`;
  await page.goto('/settings/services/new');
  await expect(heading(page, form.createHeading)).toBeVisible();
  await page.getByLabel(form.name).fill(name);
  await page.getByLabel(form.price).fill('5');

  // The server makes the service, and a proxy on the way answers 502 in its place.
  const createService = (url: URL) => url.pathname === '/api/v1/services';
  await page.route(createService, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch();
    return route.fulfill({ status: 502, contentType: 'text/plain', body: 'Bad gateway' });
  });
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(form.failed)).toBeVisible();
  await expect(page.getByText(form.saved)).toHaveCount(0);
  await expect(heading(page, form.createHeading)).toBeVisible();
  await expect(page.getByLabel(form.name)).toHaveValue(name);

  // The same input again is the service the first try made: no second one.
  await page.unroute(createService);
  await page.getByRole('button', { name: form.save }).click();
  await expect(heading(page, name)).toBeVisible();
  expect(await servicesNamed(page, name)).toEqual([null]);
});

test('a new service saved after the user left the form leaves them where they went', async ({
  page,
}, testInfo) => {
  const word = uniqueWord(testInfo);
  const name = `E2E Left behind ${word}`;
  await page.goto(`/settings/services?q=${word}`);
  await expect(page.getByText(text.notFound)).toBeVisible();
  await page.getByRole('link', { name: text.create }).click();
  await expect(heading(page, form.createHeading)).toBeVisible();
  await page.getByLabel(form.name).fill(name);
  await page.getByLabel(form.price).fill('100');

  // The server gets the new service only once the user has gone back to the list.
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === '/api/v1/services',
    async (route) => {
      if (route.request().method() === 'POST') await released;
      return route.continue();
    },
  );
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByRole('button', { name: form.saving })).toBeDisabled();
  await page.goBack();
  await expect(heading(page, text.heading)).toBeVisible();

  // ...and has started another new service by the time the first is saved.
  await page.getByRole('link', { name: text.create }).click();
  await expect(heading(page, form.createHeading)).toBeVisible();
  const next = `E2E Next ${word}`;
  await page.getByLabel(form.name).fill(next);
  // A save reads the categories again, once it has taken the new service in.
  const categoriesRead = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/v1/services/categories',
  );
  release();
  await categoriesRead;

  // Saved, the first service exists, and the user stays on the form they started, input and all.
  expect(await servicesNamed(page, name)).toEqual([null]);
  await expect(heading(page, form.createHeading)).toBeVisible();
  await expect(page.getByLabel(form.name)).toHaveValue(next);

  // Back on the list, the first service is in it.
  await page.goBack();
  const list = page.getByRole('list', { name: text.listLabel });
  await expect(list.getByRole('link', { name: new RegExp(name) })).toBeVisible();

  // One who stays on the form goes to the new service, even at an address typed in another case
  // with a slash at the end.
  const stayed = `E2E Stayed ${word}`;
  await page.goto('/Settings/Services/New/');
  await page.getByLabel(form.name).fill(stayed);
  await page.getByLabel(form.price).fill('100');
  await page.getByRole('button', { name: form.save }).click();
  await expect(heading(page, stayed)).toBeVisible();
});

test('an edit whose answer is lost, sent again, is the edit it made', async ({
  page,
}, testInfo) => {
  const name = `E2E Lost edit ${uniqueWord(testInfo)}`;
  const serviceId = await addService(page, { name, price: 100_000, unit: 'hour' });
  await page.goto(`/settings/services/${serviceId}`);
  await expect(page.getByLabel(form.price)).toHaveValue('1000,00');
  await page.getByLabel(form.price).fill('1100');

  const service = (url: URL) => url.pathname === `/api/v1/services/${serviceId}`;
  const answer = await loseAnswers(page, service, 'PATCH');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByLabel(form.price)).not.toBeEditable();
  answer();
  await expect(page.getByText(form.unreachable)).toBeVisible();
  await expect(page.getByText(form.saved)).toHaveCount(0);

  // The first try saved, so the version moved on: the retry is no conflict with itself.
  await page.unroute(service);
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(form.saved)).toBeVisible();
  await expect(page.getByText(form.conflict)).toHaveCount(0);
  expect((await serviceOf(page, serviceId)).price).toBe(110_000);
});

test('an edit over someone else’s change is refused, and the form reads the service again', async ({
  page,
}, testInfo) => {
  const name = `E2E Conflict ${uniqueWord(testInfo)}`;
  const serviceId = await addService(page, { name, price: 100_000, unit: 'hour' });
  await page.goto(`/settings/services/${serviceId}`);
  await expect(page.getByLabel(form.price)).toHaveValue('1000,00');
  await page.getByLabel(form.price).fill('1200');

  // Someone else changes the service meanwhile.
  await changeService(page, serviceId, { description: 'Changed elsewhere' });

  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(form.conflict)).toBeVisible();
  await expect(page.getByText(form.saved)).toHaveCount(0);

  // Reading it again fails: the form stays as it is, with what was typed, and the focus goes back
  // to the button, which reading disabled.
  const service = (url: URL) => url.pathname === `/api/v1/services/${serviceId}`;
  await page.route(service, (route) =>
    route.request().method() === 'GET' ? route.abort('failed') : route.continue(),
  );
  const reload = page.getByRole('button', { name: form.reload });
  await reload.click();
  await expect(page.getByText(card.loadFailed)).toBeVisible();
  await expect(page.getByLabel(form.price)).toHaveValue('1200');
  await expect(reload).toBeFocused();

  // Read again, the form starts over from the service as it is now, and the heading takes the
  // focus from the button, which went with its alert.
  await page.unroute(service);
  await reload.click();
  await expect(page.getByLabel(form.description)).toHaveValue('Changed elsewhere');
  await expect(page.getByLabel(form.price)).toHaveValue('1000,00');
  await expect(page.getByText(form.conflict)).toBeHidden();
  await expect(heading(page, name)).toBeFocused();
  await page.getByLabel(form.price).fill('1200');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(form.saved)).toBeVisible();
  const saved = await serviceOf(page, serviceId);
  expect(saved.price).toBe(120_000);
  expect(saved.description).toBe('Changed elsewhere');
});

test('the old price typed back after a lost answer gets the conflict, and never says saved', async ({
  page,
}, testInfo) => {
  const name = `E2E Typed back ${uniqueWord(testInfo)}`;
  const serviceId = await addService(page, { name, price: 100_000, unit: 'hour' });
  await page.goto(`/settings/services/${serviceId}`);
  await expect(page.getByLabel(form.price)).toHaveValue('1000,00');

  // The server saves the new price, and its answer is lost.
  await page.getByLabel(form.price).fill('1100');
  const service = (url: URL) => url.pathname === `/api/v1/services/${serviceId}`;
  const answer = await loseAnswers(page, service, 'PATCH');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByLabel(form.price)).not.toBeEditable();
  answer();
  await expect(page.getByText(form.unreachable)).toBeVisible();
  await page.unroute(service);
  expect(await serviceOf(page, serviceId)).toMatchObject({ price: 110_000, version: 2 });

  // The old price typed back is no change from the service the form read, but the server has
  // moved on: the save still asks it, with the version alone, and gets the conflict.
  await page.getByLabel(form.price).fill('1000');
  const refused = await saveEdit(page, serviceId);
  expect(refused.status()).toBe(409);
  expect(refused.request().postDataJSON()).toEqual({ version: 1 });
  await expect(page.getByText(form.conflict)).toBeVisible();
  await expect(page.getByText(form.saved)).toHaveCount(0);

  // Read again, the form shows the price the server has, and the old one can be saved anew.
  await page.getByRole('button', { name: form.reload }).click();
  await expect(page.getByLabel(form.price)).toHaveValue('1100,00');
  await expect(page.getByText(form.conflict)).toBeHidden();
  await page.getByLabel(form.price).fill('1000');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(form.saved)).toBeVisible();
  expect((await serviceOf(page, serviceId)).price).toBe(100_000);
});

test('a save without changes still asks the server, and says saved only once it confirms', async ({
  page,
}, testInfo) => {
  const name = `E2E Unchanged ${uniqueWord(testInfo)}`;
  const serviceId = await addService(page, { name, price: 100_000, unit: 'hour' });
  await page.goto(`/settings/services/${serviceId}`);
  await expect(heading(page, name)).toBeVisible();

  // Nothing changed meanwhile: the server answers with the service as it is, and the form says so.
  const confirmed = await saveEdit(page, serviceId);
  expect(confirmed.status()).toBe(200);
  expect(confirmed.request().postDataJSON()).toEqual({ version: 1 });
  await expect(page.getByText(form.saved)).toBeVisible();

  // Its answer lost, and the service changed elsewhere meanwhile: sent again, the save meets that
  // change. It saved nothing of its own, so it never takes that change for its own.
  const service = (url: URL) => url.pathname === `/api/v1/services/${serviceId}`;
  const answer = await loseAnswers(page, service, 'PATCH');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByLabel(form.price)).not.toBeEditable();
  answer();
  await expect(page.getByText(form.unreachable)).toBeVisible();
  await page.unroute(service);
  await changeService(page, serviceId, { description: 'Changed elsewhere' });
  const refused = await saveEdit(page, serviceId);
  expect(refused.status()).toBe(409);
  expect(refused.request().postDataJSON()).toEqual({ version: 1 });
  await expect(page.getByText(form.conflict)).toBeVisible();
  await expect(page.getByText(form.saved)).toHaveCount(0);
  await page.getByRole('button', { name: form.reload }).click();
  await expect(page.getByLabel(form.description)).toHaveValue('Changed elsewhere');

  // Archived elsewhere while the page is open: the save is refused, and the form says why.
  await archiveService(page, serviceId);
  const refusedArchived = await saveEdit(page, serviceId);
  expect(refusedArchived.status()).toBe(422);
  expect(await refusedArchived.json()).toMatchObject({ error: { code: 'SERVICE_ARCHIVED' } });
  expect(refusedArchived.request().postDataJSON()).toEqual({ version: 2 });
  await expect(page.getByText(form.archived)).toBeVisible();
  await expect(page.getByText(form.saved)).toHaveCount(0);

  // Read again, the page shows it archived, and offers only restoring it.
  await page.getByRole('button', { name: form.reload }).click();
  await expect(page.getByText(card.archived, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: card.restore })).toBeVisible();
  await expect(page.getByRole('button', { name: form.save })).toHaveCount(0);
  await expect(heading(page, name)).toBeFocused();
});

test('an archive over someone else’s change reads the service again, and says so until a save or a reload', async ({
  page,
}, testInfo) => {
  const name = `E2E Changed meanwhile ${uniqueWord(testInfo)}`;
  const serviceId = await addService(page, { name, price: 100_000, unit: 'hour' });
  await page.goto(`/settings/services/${serviceId}`);
  await expect(heading(page, name)).toBeVisible();
  const archive = async () => {
    await page.getByRole('button', { name: card.archive, exact: true }).click();
    await page
      .getByRole('dialog', { name: archiveDialog.heading })
      .getByRole('button', { name: archiveDialog.confirm })
      .click();
  };

  // The archive, over a change made elsewhere, is refused: the page reads the service again, and
  // says it changed.
  await changeService(page, serviceId, { description: 'Changed elsewhere' });
  await archive();
  await expect(page.getByText(card.changed)).toBeVisible();
  await expect(page.getByLabel(form.description)).toHaveValue('Changed elsewhere');
  expect((await serviceOf(page, serviceId)).archivedAt).toBeNull();

  // Once a save goes through, the page is the service as it is, and no longer says it changed.
  await page.getByLabel(form.price).fill('1100');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(form.saved)).toBeVisible();
  await expect(page.getByText(card.changed)).toBeHidden();

  // Nor once the form reads it again, after a save that met yet another change.
  await changeService(page, serviceId, { description: 'Changed again' });
  await archive();
  await expect(page.getByText(card.changed)).toBeVisible();
  await changeService(page, serviceId, { price: 130_000 });
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(form.conflict)).toBeVisible();
  await expect(page.getByText(form.saved)).toHaveCount(0);
  await page.getByRole('button', { name: form.reload }).click();
  await expect(page.getByLabel(form.price)).toHaveValue('1300,00');
  await expect(page.getByText(card.changed)).toBeHidden();
});

test('a service opened again is read again, and never shown as an earlier read left it', async ({
  page,
}, testInfo) => {
  const word = uniqueWord(testInfo);
  const name = `E2E Read again ${word}`;
  const serviceId = await addService(page, { name, price: 100_000, unit: 'hour' });
  await page.goto(`/settings/services?q=${word}`);
  const row = page
    .getByRole('list', { name: text.listLabel })
    .getByRole('link', { name: new RegExp(name) });
  await row.click();
  await expect(page.getByLabel(form.price)).toHaveValue('1000,00');

  // Changed elsewhere meanwhile, it shows as it is now when it is opened again.
  await page.goBack();
  await changeService(page, serviceId, { price: 120_000 });
  await row.click();
  await expect(page.getByLabel(form.price)).toHaveValue('1200,00');

  // A read that fails says so, rather than show what the page read before.
  await page.goBack();
  await changeService(page, serviceId, { price: 130_000 });
  const service = (url: URL) => url.pathname === `/api/v1/services/${serviceId}`;
  await page.route(service, (route) => route.abort('failed'));
  await row.click();
  await expect(page.getByText(card.loadFailed)).toBeVisible();
  await expect(page.getByLabel(form.price)).toHaveCount(0);
  await page.unroute(service);
  await page.getByRole('button', { name: text.retry }).click();
  await expect(page.getByLabel(form.price)).toHaveValue('1300,00');
});

test('a price that is none, below zero or above the highest is refused before it is sent', async ({
  page,
}, testInfo) => {
  const word = uniqueWord(testInfo);
  const name = `E2E Price check ${word}`;
  let posts = 0;
  const createService = (url: URL) => url.pathname === '/api/v1/services';
  await page.route(createService, (route) => {
    if (route.request().method() === 'POST') posts += 1;
    return route.continue();
  });
  await page.goto('/settings/services/new');
  await expect(heading(page, form.createHeading)).toBeVisible();
  await page.getByLabel(form.name).fill(name);

  const price = page.getByLabel(form.price);
  const refused = async (typed: string, message: string) => {
    await price.fill(typed);
    await page.getByRole('button', { name: form.save }).click();
    await expect(page.getByText(message)).toBeVisible();
    await expect(heading(page, form.createHeading)).toBeVisible();
  };
  await refused('12,345', form.priceInvalid);
  await refused('100 50', form.priceInvalid);
  await refused('1500 rub', form.priceInvalid);
  await refused('-100', form.priceNegative);
  // The field says so to a screen reader too: it is invalid, described by its hint and the message.
  await expect(price).toHaveAttribute('aria-invalid', 'true');
  await expect(price).toHaveAccessibleDescription(`${form.priceHint} ${form.priceNegative}`);
  const tooHigh = fill(form.priceTooHigh, { max: formatMoney(PRICE_MAX as Money, 'RUB') });
  await refused('100 000 000', tooHigh);
  await refused('99999999999999999999', tooHigh);
  expect(posts).toBe(0);

  // The highest price is a price, and so is 0, which says the price is agreed in each order.
  await price.fill('99 999 999,99');
  await expect(page.getByText(tooHigh)).toBeHidden();
  await price.fill('0');
  await page.getByRole('button', { name: form.save }).click();
  await expect(heading(page, name)).toBeVisible();
  expect(posts).toBe(1);
  await page.unroute(createService);

  await page.goto(`/settings/services?q=${word}`);
  const row = page
    .getByRole('list', { name: text.listLabel })
    .getByRole('link', { name: new RegExp(name) });
  await expect(row).toContainText(text.priceInOrder);
});

test('a row of the list is a card at 360 px, and a line on a PC', async ({ page }, testInfo) => {
  const word = uniqueWord(testInfo);
  const name = `E2E Layout ${word}`;
  await addService(page, {
    name,
    category: `E2E Layout category ${word}`,
    price: 123_456,
    unit: 'piece',
  });
  await page.goto(`/settings/services?q=${word}`);
  const row = page
    .getByRole('list', { name: text.listLabel })
    .getByRole('link', { name: new RegExp(name) });
  await expect(row).toBeVisible();
  expect(await scrollsSideways(page)).toBe(false);

  const nameBox = await row.getByText(name, { exact: true }).boundingBox();
  const priceBox = await row.getByText(priceWithUnit(123_456, 'piece')).boundingBox();
  if (nameBox === null || priceBox === null) throw new Error('The row shows no name or price');
  if (stacked(page)) {
    // The price below the name.
    expect(priceBox.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height - 1);
  } else {
    // The price on the name's line, at its right.
    expect(priceBox.y).toBeLessThan(nameBox.y + nameBox.height);
    expect(priceBox.x).toBeGreaterThan(nameBox.x + nameBox.width);
  }
});

test('the list shows 50 services at a time, the rest on request, and keeps them all when a read fails', async ({
  page,
}, testInfo) => {
  const word = uniqueWord(testInfo);
  // One more than a page, all found by the same word.
  for (let index = 0; index < 51; index += 1) {
    await addService(page, {
      name: `E2E Paging ${word} ${letters(26 + index)}`,
      price: 1_000,
      unit: 'service',
    });
  }
  await page.goto(`/settings/services?q=${word}`);
  const list = page.getByRole('list', { name: text.listLabel });
  await expect(list.getByRole('listitem')).toHaveCount(50);
  const more = page.getByRole('button', { name: text.more });
  const notice = page.getByRole('group', { name: text.refreshFailed });

  // The rows read again, as on coming back to the window, with the focus on the button that shows
  // more of them: it waits while they are read, and keeps the focus.
  await more.focus();
  const answer = await loseAnswers(page, listRead, 'GET');
  await comeBack(page);
  await expect(rowsArea(list)).toHaveAttribute('aria-busy', 'true');
  await expect(more).toHaveAttribute('aria-disabled', 'true');
  await expect(more).toBeFocused();

  // The read fails: the rows stay, under the notice, and the next page waits, since they may be
  // out of date where it would go on. Down where the focus stayed, the page says so too, and the
  // button, which keeps the focus, reads them again.
  answer();
  await expect(notice).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(50);
  const focused = page.locator(':focus');
  await expect(focused).toHaveAccessibleName(text.retry);
  await expect(focused).toHaveAccessibleDescription(text.refreshFailed);
  await page.unroute(listRead);
  const read = answerTo(page, 'GET', '/api/v1/services');
  await page.keyboard.press('Enter');
  expect((await read).status()).toBe(200);
  await expect(notice).toBeHidden();
  await expect(more).toBeFocused();
  await expect(more).toHaveAttribute('aria-disabled', 'false');

  await page.keyboard.press('Enter');
  await expect(list.getByRole('listitem')).toHaveCount(51);
  await expect(more).toHaveCount(0);

  // Both pages read again, the second fails: the rows of both stay, under the notice.
  const later = (url: URL) => listRead(url) && url.searchParams.has('cursor');
  await failListReads(page, later);
  const first = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return listRead(url) && !url.searchParams.has('cursor');
  });
  await comeBack(page);
  expect((await first).status()).toBe(200);
  await expect(notice).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(51);
  await page.unroute(later);
  await notice.getByRole('button', { name: text.retry }).click();
  await expect(notice).toBeHidden();
  await expect(rowsArea(list)).toHaveAttribute('aria-busy', 'false');
  await expect(list.getByRole('listitem')).toHaveCount(51);
});

test('the list a save leaves out of date keeps its rows while they are read again, and says when that fails', async ({
  page,
}, testInfo) => {
  const word = uniqueWord(testInfo);
  const name = `E2E Read after a save ${word}`;
  await addService(page, { name, price: 100_000, unit: 'hour' });
  await page.goto(`/settings/services?q=${word}`);
  const list = page.getByRole('list', { name: text.listLabel });
  const rows = rowsArea(list);
  const row = list.getByRole('link', { name: new RegExp(name) });
  await expect(row).toContainText(priceWithUnit(100_000, 'hour'));

  // A new price, saved on the service's page, leaves the list to read its rows again.
  await row.click();
  await page.getByLabel(form.price).fill('1200');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(form.saved)).toBeVisible();

  // Back on the list, the rows it showed stay, dimmed and busy, while it reads them again.
  const answer = await loseAnswers(page, listRead, 'GET');
  await page.goBack();
  await expect(rows).toHaveAttribute('aria-busy', 'true');
  await expect(rows).not.toHaveCSS('opacity', '1');
  await expect(row).toContainText(priceWithUnit(100_000, 'hour'));

  // The read fails: they stay, no longer dimmed, under a notice that says they may be out of
  // date, as the price shows they are.
  answer();
  const notice = page.getByRole('group', { name: text.refreshFailed });
  const told = notice.getByRole('alert');
  const retry = notice.getByRole('button');
  await expect(told).toHaveText(text.refreshFailed);
  await expect(rows).toHaveAttribute('aria-busy', 'false');
  await expect(rows).toHaveCSS('opacity', '1');
  await expect(row).toContainText(priceWithUnit(100_000, 'hour'));

  // Asked for from the keyboard, the retry says that it loads until it fails too; the notice is
  // then told anew, a new alert, and the button keeps the focus.
  await told.evaluate((alert) => alert.setAttribute('data-told', ''));
  const answerRetry = await loseAnswers(page, listRead, 'GET');
  await retry.press('Enter');
  await expect(retry).toHaveText(ru.app.loading);
  await expect(retry).toHaveAttribute('aria-disabled', 'true');
  await expect(rows).toHaveAttribute('aria-busy', 'true');
  await expect(retry).toBeFocused();
  answerRetry();
  await expect(retry).toHaveText(text.retry);
  await expect(retry).toHaveAttribute('aria-disabled', 'false');
  await expect(notice.locator('[data-told]')).toHaveCount(0);
  await expect(told).toHaveText(text.refreshFailed);
  await expect(retry).toBeFocused();

  // Read again with the connection back, they are as the server has them, and the focus goes
  // from the notice, which goes, to the list.
  await page.unroute(listRead);
  const read = answerTo(page, 'GET', '/api/v1/services');
  await page.keyboard.press('Enter');
  expect((await read).status()).toBe(200);
  await expect(notice).toBeHidden();
  await expect(list).toBeFocused();
  await expect(rows).toHaveAttribute('aria-busy', 'false');
  await expect(rows).toHaveCSS('opacity', '1');
  await expect(row).toContainText(priceWithUnit(120_000, 'hour'));
});

test('a unit this client doesn’t know shows as a unit in general, and a save keeps it', async ({
  page,
}, testInfo) => {
  const name = `E2E Unknown unit ${uniqueWord(testInfo)}`;
  const serviceId = await addService(page, { name, price: 100_000, unit: 'hour' });

  // A newer server sends a unit this client doesn't know.
  let sent: unknown;
  const service = (url: URL) => url.pathname === `/api/v1/services/${serviceId}`;
  await page.route(service, async (route) => {
    if (route.request().method() === 'PATCH') {
      sent = route.request().postDataJSON();
      return route.continue();
    }
    const response = await route.fetch();
    const answer = (await response.json()) as Record<string, unknown>;
    return route.fulfill({ response, json: { ...answer, unit: 'kilogram' } });
  });
  await page.goto(`/settings/services/${serviceId}`);
  await expect(heading(page, name)).toBeVisible();
  const unit = page.getByLabel(form.unit);
  await expect(unit).toHaveValue('kilogram');
  await expect(unit.locator('option:checked')).toHaveText(text.unknownUnit);

  // A change of the price sends the price alone: the unit stays as the server has it.
  await page.getByLabel(form.price).fill('1100');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(form.saved)).toBeVisible();
  expect(sent).toEqual({ version: expect.any(Number), price: 110_000 });
  await page.unroute(service);
  const saved = await serviceOf(page, serviceId);
  expect(saved.unit).toBe('hour');
  expect(saved.price).toBe(110_000);
});

test('a scan on a service’s page never drops what was typed', async ({ page }, testInfo) => {
  const word = uniqueWord(testInfo);
  const client = await page.request.post('/api/v1/clients', {
    headers: { 'idempotency-key': crypto.randomUUID() },
    data: { type: 'individual', name: `E2E Scan owner ${word}` },
  });
  expect(client.status()).toBe(201);
  const make = `Moto${word}`.toUpperCase();
  const vehicle = await page.request.post('/api/v1/vehicles', {
    headers: { 'idempotency-key': crypto.randomUUID() },
    data: { category: 'motorcycle', clientId: ((await client.json()) as { id: string }).id, make },
  });
  expect(vehicle.status()).toBe(201);
  const vehicleId = ((await vehicle.json()) as { id: string }).id;
  const name = `E2E Scan ${word}`;
  const serviceId = await addService(page, { name, price: 100_000, unit: 'service' });

  await page.goto(`/settings/services/${serviceId}`);
  await expect(heading(page, name)).toBeVisible();
  await page.getByLabel(form.description).fill('Typed description');
  await page.getByLabel(form.description).blur();

  // The scanned label names a vehicle: the banner offers it, and the page stays.
  await scan(page, `MS1:vehicle:${vehicleId}`);
  const result = page.getByRole('status', { name: ru.app.scan.heading });
  await expect(result).toContainText(make);
  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByLabel(form.description)).toHaveValue('Typed description');
});
