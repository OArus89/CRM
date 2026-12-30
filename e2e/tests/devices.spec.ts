import { fill, formatDate, ru } from '@motoservice/i18n';
import type { Browser, Page, Route } from '@playwright/test';
import { expect, type FreshServer, NEW_PC, OWNER, test } from '../fixtures.ts';
import { heading, scrollsSideways } from '../helpers.ts';

const CODE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
const TIME_ZONE = 'Europe/Moscow';

/** Sets FRESH_SERVER up through the API, as its first PC: PAGE is then signed in as the owner. */
async function setUp(page: Page, server: FreshServer) {
  const response = await page.request.post(`${server.baseURL}/api/v1/setup`, {
    data: {
      code: server.code,
      workshop: { name: 'E2E workshop', timezone: TIME_ZONE },
      owner: OWNER,
      device: { name: 'Front desk' },
    },
  });
  expect(response.status()).toBe(200);
}

/** A new PC: a browser of its own that has never reached the server, as wide as PAGE. */
async function newPc(browser: Browser, page: Page) {
  const context = await browser.newContext({
    storageState: NEW_PC,
    ignoreHTTPSErrors: true,
    viewport: page.viewportSize(),
  });
  return { context, page: await context.newPage() };
}

/**
 * What a device revoked about now shows: today's date in the workshop's time zone, or tomorrow's,
 * should midnight pass while the test runs.
 */
function revokedNow(): RegExp {
  const dates = new Set([Date.now(), Date.now() + 120_000].map((at) => formatDate(at, TIME_ZONE)));
  const texts = [...dates].map((date) => fill(ru.app.devices.revokedAt, { date }));
  return new RegExp(texts.map(escapeRegExp).join('|'));
}

/** TEXT as a regular expression that matches it literally. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, (character) => `\\${character}`);
}

/** Holds PAGE's requests to URL until release(), to see the page as it is before they're answered. */
async function hold(page: Page, url: string) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  // Left in place once released, when it lets every request through: unrouting would race the
  // held ones, which Playwright then lets through itself.
  await page.route(url, async (route) => {
    await released;
    await route.continue();
  });
  return { release };
}

/** Answers ROUTE with an error the server could have sent. */
function refuse(route: Route, status: number, code: string, headers: Record<string, string> = {}) {
  return route.fulfill({
    status,
    headers,
    contentType: 'application/json',
    json: { error: { code, message: code } },
  });
}

test.describe('on a server of its own', () => {
  // Each test sets up its own server, so that the codes it asks for replace no other test's.
  test.use({ storageState: NEW_PC, signedIn: false });

  test('a new PC pairs with the code the owner shows, and the owner revokes it', async ({
    page,
    browser,
    freshServer,
  }) => {
    test.setTimeout(90_000);
    await setUp(page, freshServer);
    await page.goto(`${freshServer.baseURL}/settings`);
    await page.getByRole('link', { name: ru.app.settings.devices }).click();
    await expect(heading(page, ru.app.devices.heading)).toBeVisible();
    const list = page.getByRole('list', { name: ru.app.devices.listLabel });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list.getByRole('listitem')).toContainText(ru.app.devices.current);
    // Nobody revokes the device they are working on.
    await expect(list.getByRole('button')).toHaveCount(0);
    expect(await scrollsSideways(page)).toBe(false);

    await page.getByRole('button', { name: ru.app.devices.pairPc }).click();
    const dialog = page.getByRole('dialog', { name: ru.app.devices.code.pcHeading });
    const shown = dialog.getByText(CODE);
    await expect(shown).toBeVisible();
    const code = (await shown.textContent()) ?? '';
    expect(await scrollsSideways(page)).toBe(false);

    const pc = await newPc(browser, page);
    try {
      await pc.page.goto(`${freshServer.baseURL}/`);
      await expect(heading(pc.page, ru.app.auth.unpaired.heading)).toBeVisible();
      expect(await scrollsSideways(pc.page)).toBe(false);
      // As a person may type it: in lowercase, without its hyphen.
      const codeField = pc.page.getByLabel(ru.app.auth.pair.code);
      await codeField.fill(code.replace('-', '').toLowerCase());
      await expect(codeField).toHaveValue(code);
      await pc.page.getByLabel(ru.app.auth.pair.name).fill('Office');
      await pc.page.getByRole('button', { name: ru.app.auth.pair.submit }).click();

      // Paired, the PC's user signs in on it.
      await expect(heading(pc.page, ru.app.auth.signIn.heading)).toBeVisible();
      await pc.page.getByLabel(ru.app.auth.signIn.login).fill(OWNER.login);
      await pc.page.getByLabel(ru.app.auth.signIn.password).fill(OWNER.password);
      await pc.page.getByRole('button', { name: ru.app.auth.signIn.submit }).click();
      await expect(heading(pc.page, ru.app.sections.home)).toBeVisible();

      // Closed, the dialog leaves the list as the server has it now.
      await dialog.getByRole('button', { name: ru.app.devices.code.close }).click();
      const office = list.getByRole('listitem').filter({ hasText: 'Office' });
      await expect(office).toContainText(ru.app.devices.kinds.pc);
      await expect(office).not.toContainText(ru.app.devices.neverSeen);

      await office
        .getByRole('button', { name: fill(ru.app.devices.revokeNamed, { name: 'Office' }) })
        .click();
      const confirm = page.getByRole('dialog', { name: ru.app.devices.revokeDialog.heading });
      await expect(confirm).toContainText('Office');
      // The row shows the server's answer at once, before the list is read again.
      const revoked = revokedNow();
      const listRead = await hold(page, '**/api/v1/devices');
      await confirm.getByRole('button', { name: ru.app.devices.revokeDialog.confirm }).click();
      await expect(office).toContainText(revoked);
      await expect(office.getByRole('button')).toHaveCount(0);
      listRead.release();

      // Revoked, the PC is back at pairing the next time its page asks the server.
      await pc.page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
      await expect(heading(pc.page, ru.app.auth.unpaired.heading)).toBeVisible();
      await expect(pc.page.getByLabel(ru.app.auth.pair.code)).toBeVisible();
    } finally {
      await pc.context.close();
    }
  });

  test('a device that changed since the list showed it is not revoked blindly', async ({
    page,
    freshServer,
    playwright,
  }) => {
    await setUp(page, freshServer);
    // A phone paired through the API.
    const issued = await page.request.post(`${freshServer.baseURL}/api/v1/devices/pairing-codes`, {
      data: { kind: 'phone' },
    });
    const { code } = (await issued.json()) as { code: string };
    const phone = await playwright.request.newContext({ ignoreHTTPSErrors: true });
    const paired = await phone.post(`${freshServer.baseURL}/api/v1/devices/pair`, {
      data: { code, kind: 'phone', name: 'Mechanic phone' },
    });
    expect(paired.status()).toBe(200);
    await phone.dispose();

    await page.goto(`${freshServer.baseURL}/settings/devices`);
    const row = page.getByRole('listitem').filter({ hasText: 'Mechanic phone' });
    await expect(row).toContainText(ru.app.devices.neverSeen);
    // Someone else changed it meanwhile.
    await page.route('**/api/v1/devices/*/revoke', (route) => refuse(route, 409, 'CONFLICT'));
    await row.getByRole('button').click();
    const confirm = page.getByRole('dialog', { name: ru.app.devices.revokeDialog.heading });
    await confirm.getByRole('button', { name: ru.app.devices.revokeDialog.confirm }).click();
    await expect(page.getByText(ru.app.devices.conflict)).toBeVisible();
    await expect(confirm).toBeHidden();
    await expect(row).toContainText(ru.app.devices.neverSeen);

    // The server revokes it, but its answer is lost: the page says it can't tell, and the dialog
    // stays. A retry, with the version the list showed, is then a success that changes nothing.
    await page.unroute('**/api/v1/devices/*/revoke');
    await page.route('**/api/v1/devices/*/revoke', async (route) => {
      await route.fetch();
      await route.abort();
    });
    const revoked = revokedNow();
    await row.getByRole('button').click();
    await confirm.getByRole('button', { name: ru.app.devices.revokeDialog.confirm }).click();
    await expect(confirm.getByText(ru.app.devices.revokeDialog.unreachable)).toBeVisible();
    await page.unroute('**/api/v1/devices/*/revoke');
    await confirm.getByRole('button', { name: ru.app.devices.revokeDialog.confirm }).click();
    await expect(confirm).toBeHidden();
    await expect(page.getByText(ru.app.devices.conflict)).toBeHidden();
    await expect(row).toContainText(revoked);
    await expect(row.getByRole('button')).toHaveCount(0);
  });
});

test('a phone code comes as a QR code, which a server without a LAN address can not make', async ({
  page,
}) => {
  await page.goto('/settings/devices');
  // The test server listens on loopback only.
  await page.getByRole('button', { name: ru.app.devices.pairPhone }).click();
  const dialog = page.getByRole('dialog', { name: ru.app.devices.code.phoneHeading });
  await expect(dialog.getByText(ru.app.devices.code.phoneUnavailable)).toBeVisible();

  // A server on the workshop LAN.
  await page.route('**/api/v1/devices/pairing-codes', (route) =>
    route.fulfill({
      contentType: 'application/json',
      json: {
        code: '7KQ4-M2XD',
        kind: 'phone',
        expiresAt: Date.UTC(2026, 11, 30, 9, 15),
        bootstrapUrl: 'http://192.168.1.10:8088/',
        caFingerprint: 'AB:CD',
        qrText: 'http://192.168.1.10:8088/#v=1&ca=abcd&p=8443&h=192.168.1.10&c=7KQ4-M2XD',
      },
    }),
  );
  await dialog.getByRole('button', { name: ru.app.devices.code.newCode }).click();
  await expect(dialog.getByRole('img', { name: ru.app.devices.code.qrLabel })).toBeVisible();
  await expect(dialog.getByText('7KQ4-M2XD')).toBeVisible();
  await expect(dialog.getByText('http://192.168.1.10:8088/')).toBeVisible();
  // In the workshop's time zone, Moscow: 9:15 UTC is 12:15 there.
  await expect(
    dialog.getByText(fill(ru.app.devices.code.expires, { time: '12:15' })),
  ).toBeVisible();
  expect(await scrollsSideways(page)).toBe(false);
  await dialog.getByRole('button', { name: ru.app.devices.code.close }).click();
  await expect(dialog).toBeHidden();
});

test.describe('pairing this PC', () => {
  test.use({ storageState: NEW_PC, signedIn: false });

  test('says why a code was refused, and keeps what was typed', async ({ page }) => {
    await page.goto('/');
    await expect(heading(page, ru.app.auth.unpaired.heading)).toBeVisible();
    const codeField = page.getByLabel(ru.app.auth.pair.code);
    const submit = page.getByRole('button', { name: ru.app.auth.pair.submit });

    // Checked before anything is sent.
    await codeField.fill('7KQ4');
    await submit.click();
    await expect(page.getByText(ru.app.auth.pair.incomplete)).toBeVisible();
    await expect(page.getByText(ru.app.form.required)).toBeVisible();

    await codeField.fill('7KQ4M2XD');
    await page.getByLabel(ru.app.auth.pair.name).fill('Office');
    const answers = [
      (route: Route) => refuse(route, 401, 'INVALID_PAIRING_CODE'),
      (route: Route) => refuse(route, 409, 'WRONG_DEVICE_KIND'),
      (route: Route) => refuse(route, 429, 'RATE_LIMITED', { 'retry-after': '840' }),
      (route: Route) => route.abort(),
    ];
    await page.route('**/api/v1/devices/pair', (route) => answers.shift()?.(route));
    for (const message of [
      ru.app.auth.pair.invalid,
      ru.app.auth.pair.wrongKind,
      fill(ru.app.auth.pair.rateLimited.many, { count: 14 }),
      ru.app.auth.pair.unreachable,
    ]) {
      await submit.click();
      await expect(page.getByText(message)).toBeVisible();
    }
    await expect(codeField).toHaveValue('7KQ4-M2XD');
    await expect(page.getByLabel(ru.app.auth.pair.name)).toHaveValue('Office');
    await expect(heading(page, ru.app.auth.unpaired.heading)).toBeVisible();
  });
});
