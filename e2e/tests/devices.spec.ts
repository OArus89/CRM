import { fill, formatDate, ru } from '@motoservice/i18n';
import type { Browser, Page, Route } from '@playwright/test';
import { expect, NEW_PC, OWNER, setUp, test, TIME_ZONE } from '../fixtures.ts';
import { heading, scrollsSideways } from '../helpers.ts';

/** What Chrome on Windows says of itself, which names the PC it pairs. */
const CHROME_ON_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

/** What Firefox on Linux says of itself: the owner's PC, told apart from the new one by it. */
const FIREFOX_ON_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:141.0) Gecko/20100101 Firefox/141.0';

/**
 * A new PC: a browser of its own that has never reached the server, as wide as PAGE, and Chrome on
 * Windows by what it says.
 */
async function newPc(browser: Browser, page: Page) {
  const context = await browser.newContext({
    storageState: NEW_PC,
    ignoreHTTPSErrors: true,
    viewport: page.viewportSize(),
    userAgent: CHROME_ON_WINDOWS,
  });
  return { context, page: await context.newPage() };
}

async function signInOn(page: Page) {
  await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();
  await page.getByLabel(ru.app.auth.signIn.login).fill(OWNER.login);
  await page.getByLabel(ru.app.auth.signIn.password).fill(OWNER.password);
  await page.getByRole('button', { name: ru.app.auth.signIn.submit }).click();
  await expect(heading(page, ru.app.sections.home)).toBeVisible();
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
  // Each test sets up its own server, so that the codes it asks for replace no other test's. The
  // owner's PC, which setting up pairs, is named by what it says, apart from the new PC.
  test.use({ storageState: NEW_PC, signedIn: false, userAgent: FIREFOX_ON_LINUX });

  test('a new PC pairs by signing in, and the owner revokes it, which signs it out', async ({
    page,
    browser,
    freshServer,
  }) => {
    test.setTimeout(90_000);
    await setUp(page, freshServer);
    await page.goto(`${freshServer.baseURL}/settings`);
    await page.getByRole('link', { name: ru.app.settings.devices }).click();
    await expect(heading(page, ru.app.devices.heading)).toBeVisible();
    await expect(page.getByText(ru.app.devices.pcHint)).toBeVisible();
    const list = page.getByRole('list', { name: ru.app.devices.listLabel });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list.getByRole('listitem')).toContainText(ru.app.devices.current);
    // Nobody revokes the device they are working on.
    await expect(list.getByRole('button')).toHaveCount(0);
    expect(await scrollsSideways(page)).toBe(false);

    const pc = await newPc(browser, page);
    try {
      // The new PC needs nothing from the owner: its user signs in, which pairs it.
      await pc.page.goto(`${freshServer.baseURL}/`);
      expect(await scrollsSideways(pc.page)).toBe(false);
      await signInOn(pc.page);

      // Read again, the list has it, named by its browser and system.
      await page.reload();
      const name = 'Chrome · Windows';
      const office = list.getByRole('listitem').filter({ hasText: name });
      await expect(office).toContainText(ru.app.devices.kinds.pc);
      await expect(office).not.toContainText(ru.app.devices.neverSeen);

      await office
        .getByRole('button', { name: fill(ru.app.devices.revokeNamed, { name }) })
        .click();
      const confirm = page.getByRole('dialog', { name: ru.app.devices.revokeDialog.heading });
      await expect(confirm).toContainText(name);
      // The row shows the server's answer at once, before the list is read again.
      const revoked = revokedNow();
      const listRead = await hold(page, '**/api/v1/devices');
      await confirm.getByRole('button', { name: ru.app.devices.revokeDialog.confirm }).click();
      await expect(office).toContainText(revoked);
      await expect(office.getByRole('button')).toHaveCount(0);
      listRead.release();

      // Revoked, the PC is signed out the next time its page asks the server; signing in again
      // pairs it anew.
      await pc.page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
      await signInOn(pc.page);
      await page.reload();
      await expect(list.getByRole('listitem').filter({ hasText: name })).toHaveCount(2);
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
  // The QR code carries the code: nobody types it.
  await expect(dialog.getByText('7KQ4-M2XD')).toHaveCount(0);
  await expect(dialog.getByText('http://192.168.1.10:8088/')).toBeVisible();
  // In the workshop's time zone, Moscow: 9:15 UTC is 12:15 there.
  await expect(
    dialog.getByText(fill(ru.app.devices.code.expires, { time: '12:15' })),
  ).toBeVisible();
  expect(await scrollsSideways(page)).toBe(false);
  await dialog.getByRole('button', { name: ru.app.devices.code.close }).click();
  await expect(dialog).toBeHidden();
});
