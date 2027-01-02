import { fill, formatInteger, ru } from '@motoservice/i18n';
import type { Page, Response, TestInfo } from '@playwright/test';
import { expect, NEW_PC, setUp, test } from '../fixtures.ts';
import { answerTo, heading, loseAnswers, scan, scrollsSideways } from '../helpers.ts';

// Settings → the print details (docs/modules/work-orders.md, Web; decision 9). They are the
// workshop's, one text for everyone: each test that saves them runs on a server of its own, since
// on the shared server the run at the other width would change them under this one. The tests on
// the shared server never save them.

const text = ru.app.printDetails;

/** The limits of packages/domain: PRINT_DETAILS_MAX_LENGTH and PRINT_DETAILS_MAX_LINES. */
const MAX_LENGTH = 1000;
const MAX_LINES = 10;

/** What the form says of print details over the limits, which it names. */
const TOO_LONG = fill(text.tooLong, { length: formatInteger(MAX_LENGTH), lines: MAX_LINES });

/** The address of the API's print details. */
const WORKSHOP_PATH = '/api/v1/workshop';
const workshopRoute = (url: URL): boolean => url.pathname === WORKSHOP_PATH;

/** N lines of text, each named by its number. */
const lines = (n: number): string =>
  Array.from({ length: n }, (_, index) => `Line ${index + 1}`).join('\n');

interface Settings {
  readonly name: string;
  readonly printDetails: string | null;
  readonly version: number;
}

/** The workshop's settings as the server at BASE has them. */
async function settingsOf(page: Page, base: string): Promise<Settings> {
  const response = await page.request.get(`${base}${WORKSHOP_PATH}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as Settings;
}

/** Saves PRINT_DETAILS on the server at BASE through the API, as someone else would meanwhile. */
async function changeDetails(page: Page, base: string, printDetails: string | null) {
  const { version } = await settingsOf(page, base);
  const response = await page.request.patch(`${base}${WORKSHOP_PATH}`, {
    data: { version, printDetails },
  });
  expect(response.status()).toBe(200);
}

/** Presses Save: the server's answer to the save it sends. */
async function save(page: Page): Promise<Response> {
  const answered = answerTo(page, 'PATCH', WORKSHOP_PATH);
  await page.getByRole('button', { name: text.save }).click();
  return answered;
}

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

/** A word no other test, or run, puts in a name. Letters alone, as the other tests tag theirs. */
function uniqueWord(testInfo: TestInfo): string {
  return `${testInfo.project.name}${letters(Date.now())}${letters(Math.floor(Math.random() * 26 ** 4))}`;
}

test.describe('on a server of its own', () => {
  test.use({ storageState: NEW_PC, signedIn: false });

  test('the owner saves the print details from Settings, the session has them, and emptied they clear', async ({
    page,
    freshServer,
  }) => {
    test.setTimeout(90_000);
    await setUp(page, freshServer);
    const base = freshServer.baseURL;
    const { version } = await settingsOf(page, base);

    // Settings has them, for the owner.
    await page.goto(`${base}/settings`);
    const link = page.getByRole('link', { name: ru.app.settings.printDetails });
    await link.click();
    await expect(heading(page, text.heading)).toBeVisible();
    const field = page.getByLabel(text.field);
    await expect(field).toHaveValue('');
    await expect(field).toHaveAccessibleDescription(text.hint);
    expect(await scrollsSideways(page)).toBe(false);

    // Typed with blank lines and spaces around them, which print as nothing, and which the save
    // leaves out.
    const details = 'Main street 1\nPhone +7 900 000-00-00\nTax number 7700000000';
    await field.fill(`\n  ${details}  \n\n`);
    const saved = await save(page);
    expect(saved.status()).toBe(200);
    expect(saved.request().postDataJSON()).toEqual({ version, printDetails: details });
    await expect(page.getByText(text.saved)).toBeVisible();
    await expect(field).toHaveValue(details);

    // The server's session has them at once, for the printed documents: this asks the server
    // itself, not the page, whose own copy of the session the print views will show.
    const session = await page.request.get(`${base}/api/v1/auth/session`);
    expect(await session.json()).toMatchObject({ workshop: { printDetails: details } });

    // Opened again, the page reads them anew, rather than show what this visit left: a change
    // made elsewhere meanwhile shows.
    await page.goBack();
    await expect(heading(page, ru.app.sections.settings)).toBeVisible();
    await changeDetails(page, base, 'Changed elsewhere 2');
    await link.click();
    await expect(field).toHaveValue('Changed elsewhere 2');

    // A save without changes still asks the server, with the version alone, and says saved only
    // once the server confirms.
    await page.reload();
    await expect(field).toHaveValue('Changed elsewhere 2');
    await expect(page.getByText(text.saved)).toHaveCount(0);
    const unchanged = await save(page);
    expect(unchanged.status()).toBe(200);
    expect(unchanged.request().postDataJSON()).toEqual({ version: version + 2 });
    await expect(page.getByText(text.saved)).toBeVisible();

    // Emptied, the field clears them.
    await field.fill('  \n ');
    const cleared = await save(page);
    expect(cleared.status()).toBe(200);
    expect(cleared.request().postDataJSON()).toEqual({ version: version + 2, printDetails: null });
    await expect(page.getByText(text.saved)).toBeVisible();
    await expect(field).toHaveValue('');
    expect((await settingsOf(page, base)).printDetails).toBeNull();
  });

  test('a save whose answer is lost keeps the text, says so, and sent again is the save it made', async ({
    page,
    freshServer,
  }) => {
    test.setTimeout(90_000);
    await setUp(page, freshServer);
    const base = freshServer.baseURL;
    await page.goto(`${base}/settings/print-details`);
    const field = page.getByLabel(text.field);
    await expect(field).toHaveValue('');
    await field.fill('Main street 1');

    // The server saves them, and its answer is lost.
    const answer = await loseAnswers(page, workshopRoute, 'PATCH');
    await page.getByRole('button', { name: text.save }).click();
    await expect(field).not.toBeEditable();
    answer();
    await expect(page.getByText(text.unreachable)).toBeVisible();
    await expect(page.getByText(text.saved)).toHaveCount(0);
    await expect(field).toHaveValue('Main street 1');
    await page.unroute(workshopRoute);

    // Sent again unchanged, the save meets the version its first try moved on, and reads the
    // details again, which hold its change: it is the save it made, never a conflict with itself.
    const retried = await save(page);
    expect(retried.status()).toBe(409);
    await expect(page.getByText(text.saved)).toBeVisible();
    await expect(page.getByText(text.conflict)).toHaveCount(0);
    expect(await settingsOf(page, base)).toMatchObject({ printDetails: 'Main street 1' });

    // Another save whose answer is lost, then the old text typed back: no change from what the
    // form read, but the server has moved on, so the save, with the version alone, gets the
    // conflict, and never says saved.
    await field.fill('Main street 2');
    const answerAgain = await loseAnswers(page, workshopRoute, 'PATCH');
    await page.getByRole('button', { name: text.save }).click();
    await expect(field).not.toBeEditable();
    answerAgain();
    await expect(page.getByText(text.unreachable)).toBeVisible();
    await page.unroute(workshopRoute);
    const { version } = await settingsOf(page, base);
    await field.fill('Main street 1');
    const refused = await save(page);
    expect(refused.status()).toBe(409);
    expect(refused.request().postDataJSON()).toEqual({ version: version - 1 });
    await expect(page.getByText(text.conflict)).toBeVisible();
    await expect(page.getByText(text.saved)).toHaveCount(0);

    // Read again, the form shows what the server has.
    await page.getByRole('button', { name: text.reload }).click();
    await expect(field).toHaveValue('Main street 2');
    await expect(page.getByText(text.conflict)).toBeHidden();
  });

  test('a save whose answer is lost never takes someone else’s change after it for its own', async ({
    page,
    freshServer,
  }) => {
    test.setTimeout(90_000);
    await setUp(page, freshServer);
    const base = freshServer.baseURL;
    await page.goto(`${base}/settings/print-details`);
    const field = page.getByLabel(text.field);
    await expect(field).toHaveValue('');
    await field.fill('Mine street 1');

    // The server saves them, and its answer is lost; then someone else saves theirs.
    const answer = await loseAnswers(page, workshopRoute, 'PATCH');
    await page.getByRole('button', { name: text.save }).click();
    await expect(field).not.toBeEditable();
    answer();
    await expect(page.getByText(text.unreachable)).toBeVisible();
    await page.unroute(workshopRoute);
    await changeDetails(page, base, 'Their street 2');

    // Sent again unchanged, the save meets the conflict, and the details read again are theirs,
    // not the change it sent: it is refused, and never says saved.
    const refused = await save(page);
    expect(refused.status()).toBe(409);
    expect(refused.request().postDataJSON()).toMatchObject({ printDetails: 'Mine street 1' });
    await expect(page.getByText(text.conflict)).toBeVisible();
    await expect(page.getByText(text.saved)).toHaveCount(0);
    await expect(field).toHaveValue('Mine street 1');
  });

  test('a save of no change whose answer is lost gets the conflict of a change made after it', async ({
    page,
    freshServer,
  }) => {
    test.setTimeout(90_000);
    await setUp(page, freshServer);
    const base = freshServer.baseURL;
    const { version } = await settingsOf(page, base);
    await page.goto(`${base}/settings/print-details`);
    const field = page.getByLabel(text.field);
    await expect(field).toHaveValue('');

    // A save that changes nothing, whose answer is lost; then someone else saves theirs.
    const answer = await loseAnswers(page, workshopRoute, 'PATCH');
    await page.getByRole('button', { name: text.save }).click();
    await expect(field).not.toBeEditable();
    answer();
    await expect(page.getByText(text.unreachable)).toBeVisible();
    await page.unroute(workshopRoute);
    await changeDetails(page, base, 'Their street 2');

    // Sent again, the save can't have moved the version, so the conflict it meets is someone
    // else's change: the form says so as it is, with nothing to read again, and never says saved.
    let reads = 0;
    page.on('request', (request) => {
      if (request.method() === 'GET' && workshopRoute(new URL(request.url()))) reads += 1;
    });
    const refused = await save(page);
    expect(refused.status()).toBe(409);
    expect(refused.request().postDataJSON()).toEqual({ version });
    await expect(page.getByText(text.conflict)).toBeVisible();
    await expect(page.getByText(text.saved)).toHaveCount(0);
    expect(reads).toBe(0);
  });

  test('a save over someone else’s change is refused, and the form reads the details again', async ({
    page,
    freshServer,
  }) => {
    test.setTimeout(90_000);
    await setUp(page, freshServer);
    const base = freshServer.baseURL;
    await page.goto(`${base}/settings/print-details`);
    const field = page.getByLabel(text.field);
    await expect(field).toHaveValue('');
    await field.fill('Mine street 1');

    // Someone else saves theirs meanwhile.
    await changeDetails(page, base, 'Their street 2');
    const refused = await save(page);
    expect(refused.status()).toBe(409);
    await expect(page.getByText(text.conflict)).toBeVisible();
    await expect(page.getByText(text.saved)).toHaveCount(0);
    await expect(field).toHaveValue('Mine street 1');

    // Reading them again fails: the form stays as it is, with what was typed, and the focus goes
    // back to the button, which reading disabled.
    await page.route(workshopRoute, (route) =>
      route.request().method() === 'GET' ? route.abort('failed') : route.continue(),
    );
    const reload = page.getByRole('button', { name: text.reload });
    await reload.click();
    await expect(page.getByText(text.loadFailed)).toBeVisible();
    await expect(field).toHaveValue('Mine street 1');
    await expect(reload).toBeFocused();

    // Read again, the form starts over from theirs, and the heading takes the focus from the
    // button, which went with its alert. Typed anew, the user's own saves.
    await page.unroute(workshopRoute);
    await reload.click();
    await expect(field).toHaveValue('Their street 2');
    await expect(page.getByText(text.conflict)).toBeHidden();
    await expect(heading(page, text.heading)).toBeFocused();
    await field.fill('Mine street 1');
    await page.getByRole('button', { name: text.save }).click();
    await expect(page.getByText(text.saved)).toBeVisible();
    expect(await settingsOf(page, base)).toMatchObject({ printDetails: 'Mine street 1' });
  });
});

test('print details over 1 000 characters or 10 lines are refused before they are sent', async ({
  page,
}) => {
  let saves = 0;
  await page.route(workshopRoute, (route) => {
    if (route.request().method() === 'PATCH') saves += 1;
    return route.continue();
  });
  await page.goto('/settings/print-details');
  const field = page.getByLabel(text.field);
  const saveButton = page.getByRole('button', { name: text.save });
  await expect(field).toBeEditable();
  expect(await scrollsSideways(page)).toBe(false);

  // Eleven lines: the form says so, and takes the focus to the field.
  await field.fill(lines(MAX_LINES + 1));
  await saveButton.click();
  await expect(page.getByText(TOO_LONG)).toBeVisible();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toBeFocused();

  // Ten, with blank lines around them, which print as nothing, fit: the message goes as it is typed.
  await field.fill(`\n\n${lines(MAX_LINES)}\n \n`);
  await expect(page.getByText(TOO_LONG)).toHaveCount(0);
  await expect(field).not.toHaveAttribute('aria-invalid');

  // So do 1,000 characters, and 1,001 don't.
  await field.fill('x'.repeat(MAX_LENGTH));
  await expect(page.getByText(TOO_LONG)).toHaveCount(0);
  await field.fill('x'.repeat(MAX_LENGTH + 1));
  await expect(field).toHaveValue('x'.repeat(MAX_LENGTH + 1));
  await saveButton.click();
  await expect(page.getByText(TOO_LONG)).toBeVisible();
  await expect(field).toBeFocused();
  expect(saves).toBe(0);
});

test('print details the server finds over its limits are refused in the same words', async ({
  page,
}) => {
  // A server whose limits are other than this client's, such as a newer one.
  await page.route(workshopRoute, (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({
          status: 400,
          json: { error: { code: 'VALIDATION_FAILED', message: 'VALIDATION_FAILED' } },
        })
      : route.continue(),
  );
  await page.goto('/settings/print-details');
  const field = page.getByLabel(text.field);
  await expect(field).toBeEditable();
  await field.fill('Main street 1');

  await save(page);
  await expect(page.getByText(TOO_LONG)).toBeVisible();
  await expect(field).toBeFocused();
  await expect(page.getByText(text.saved)).toHaveCount(0);
  await expect(field).toHaveValue('Main street 1');

  // Once the text changes, the server hasn't refused it.
  await field.fill('Main street 2');
  await expect(page.getByText(TOO_LONG)).toHaveCount(0);
});

test('without workshop.edit, Settings offers no print details, and their page says so', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/session', async (route) => {
    const response = await route.fetch();
    const session = (await response.json()) as { permissions: string[] };
    const permissions = session.permissions.filter((code) => code !== 'workshop.edit');
    await route.fulfill({ response, json: { ...session, permissions } });
  });
  let read = false;
  await page.route(workshopRoute, (route) => {
    read = true;
    return route.continue();
  });

  await page.goto('/settings');
  await expect(page.getByRole('link', { name: ru.app.settings.services })).toBeVisible();
  await expect(page.getByRole('link', { name: ru.app.settings.printDetails })).toHaveCount(0);

  await page.goto('/settings/print-details');
  await expect(heading(page, text.heading)).toBeVisible();
  await expect(page.getByText(text.noPermission)).toBeVisible();
  await expect(page.getByLabel(text.field)).toHaveCount(0);
  expect(read).toBe(false);
});

test('a read of the print details that fails says so, and the retry shows the form', async ({
  page,
}) => {
  await page.route(workshopRoute, (route) => route.abort('failed'));
  await page.goto('/settings/print-details');
  await expect(page.getByText(text.loadFailed)).toBeVisible();
  await expect(page.getByLabel(text.field)).toHaveCount(0);

  await page.unroute(workshopRoute);
  await page.getByRole('button', { name: text.retry }).click();
  await expect(page.getByLabel(text.field)).toBeEditable();
  await expect(page.getByText(text.loadFailed)).toHaveCount(0);
});

test('a read the server refuses, though the session grants the right, says the user lacks it', async ({
  page,
}) => {
  // The right taken away since the session was read.
  await page.route(workshopRoute, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'FORBIDDEN' } } })
      : route.continue(),
  );
  const read = answerTo(page, 'GET', WORKSHOP_PATH);
  await page.goto('/settings/print-details');
  expect((await read).status()).toBe(403);

  await expect(page.getByText(text.noPermission)).toBeVisible();
  await expect(page.getByLabel(text.field)).toHaveCount(0);
  await expect(page.getByText(text.loadFailed)).toHaveCount(0);
  await expect(page.getByRole('button', { name: text.retry })).toHaveCount(0);
});

test('a save the server refuses for want of the right says so, and keeps the text', async ({
  page,
}) => {
  // The right taken away since the page read the print details.
  await page.route(workshopRoute, (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'FORBIDDEN' } } })
      : route.continue(),
  );
  await page.goto('/settings/print-details');
  const field = page.getByLabel(text.field);
  await expect(field).toBeEditable();
  await field.fill('Main street 1');

  expect((await save(page)).status()).toBe(403);
  await expect(page.getByRole('alert').filter({ hasText: text.noPermission })).toBeVisible();
  await expect(page.getByText(text.saved)).toHaveCount(0);
  await expect(field).toHaveValue('Main street 1');
  await expect(field).toBeEditable();
});

test('a scan on the print details page never drops what was typed', async ({ page }, testInfo) => {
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

  await page.goto('/settings/print-details');
  const field = page.getByLabel(text.field);
  await field.fill('Typed street 1');
  await field.blur();

  // The scanned label names a vehicle: the banner offers it, and the page stays.
  await scan(page, `MS1:vehicle:${vehicleId}`);
  const result = page.getByRole('status', { name: ru.app.scan.heading });
  await expect(result).toContainText(make);
  await expect(heading(page, text.heading)).toBeVisible();
  await expect(field).toHaveValue('Typed street 1');
});
