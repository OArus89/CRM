import { fill, formatDateTime, plural, ru } from '@motoservice/i18n';
import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test';
import { expect, NEW_PC, OWNER, setUp, test, TIME_ZONE } from '../fixtures.ts';
import { heading, scrollsSideways } from '../helpers.ts';

const text = ru.app.backups.restore;

/** The dialog that asks before restoring the backup made at DATE_TIME. */
function restoreDialog(page: Page, dateTime: string) {
  return page.getByRole('dialog', { name: fill(text.heading, { dateTime }) });
}

/** Opens the dialog for the backup made at DATE_TIME, and confirms with PASSWORD. */
async function confirmRestore(page: Page, dateTime: string, password: string) {
  const dialog = restoreDialog(page, dateTime);
  if (!(await dialog.isVisible())) {
    await page.getByRole('button', { name: fill(text.actionNamed, { dateTime }) }).click();
  }
  await dialog.getByLabel(text.password).fill(password);
  await dialog.getByRole('button', { name: text.confirm }).click();
  return dialog;
}

/** The code of the error RESPONSE carries. */
async function errorCode(response: { json: () => Promise<unknown> }): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

/** Where a session check of REQUEST stands: down while the server restarts, else what it says. */
async function sessionState(request: APIRequestContext, baseURL: string): Promise<string> {
  const response = await request.get(`${baseURL}/api/v1/auth/session`).catch(() => undefined);
  if (response === undefined) return 'down';
  return response.ok() ? 'signed in' : await errorCode(response).catch(() => 'down');
}

/** A browser of a PC named NAME, which FRONT_DESK pairs with the server at BASE_URL. */
async function pairedPc(
  browser: Browser,
  frontDesk: APIRequestContext,
  baseURL: string,
  name: string,
): Promise<BrowserContext> {
  const issued = await frontDesk.post(`${baseURL}/api/v1/devices/pairing-codes`, {
    data: { kind: 'pc' },
  });
  const { code } = (await issued.json()) as { code: string };
  const pc = await browser.newContext({ storageState: NEW_PC, ignoreHTTPSErrors: true });
  const paired = await pc.request.post(`${baseURL}/api/v1/devices/pair`, {
    data: { kind: 'pc', code, name },
  });
  expect(paired.status()).toBe(200);
  return pc;
}

test.describe('on a server of its own', () => {
  // A restore replaces the server's data, and restarts it.
  test.use({ storageState: NEW_PC, signedIn: false });

  test('a restore brings back the data of its backup, and everyone signs in again', async ({
    page,
    browser,
    freshServer,
  }) => {
    test.setTimeout(120_000);
    const base = freshServer.baseURL;
    const frontDesk = page.request;
    await setUp(page, freshServer);
    const made = await frontDesk.post(`${base}/api/v1/backups`);
    expect(made.status()).toBe(200);
    const { name, createdAt } = (await made.json()) as { name: string; createdAt: number };

    // Two PCs paired once the backup was made, which the restored data never knew.
    const office = await pairedPc(browser, frontDesk, base, 'Office');
    const garage = await pairedPc(browser, frontDesk, base, 'Garage');
    try {
      const credentials = { login: OWNER.login, password: OWNER.password };
      expect(
        (await office.request.post(`${base}/api/v1/auth/sign-in`, { data: credentials })).status(),
      ).toBe(200);
      const wrong = await office.request.post(`${base}/api/v1/backups/${name}/restore`, {
        data: { password: 'not the password' },
      });
      expect(wrong.status()).toBe(403);
      expect(await errorCode(wrong)).toBe('WRONG_PASSWORD');
      const asked = await office.request.post(`${base}/api/v1/backups/${name}/restore`, {
        data: { password: OWNER.password },
      });
      expect(asked.status()).toBe(202);

      // Back with the backup's data, where no one is signed in. The office asked, so it stays
      // paired; the front desk was paired by the setup, before the backup was made.
      await expect
        .poll(() => sessionState(office.request, base), { timeout: 60_000, intervals: [250] })
        .toBe('UNAUTHENTICATED');
      expect(await sessionState(frontDesk, base)).toBe('UNAUTHENTICATED');
      expect(await sessionState(garage.request, base)).toBe('DEVICE_NOT_PAIRED');

      const signedIn = await office.request.post(`${base}/api/v1/auth/sign-in`, {
        data: credentials,
      });
      expect(signedIn.status()).toBe(200);
      const list = (await (await office.request.get(`${base}/api/v1/backups`)).json()) as {
        lastRestore: unknown;
        backups: { name: string }[];
      };
      expect(list.lastRestore).toMatchObject({
        backupName: name,
        backupCreatedAt: createdAt,
        outcome: 'restored',
        reason: null,
      });
      expect(list.backups.map((backup) => backup.name)).toContain(name);
    } finally {
      await office.close();
      await garage.close();
    }
  });

  test('the owner restores a backup on the backups page, then signs in again', async ({
    page,
    freshServer,
  }) => {
    test.setTimeout(120_000);
    const base = freshServer.baseURL;
    await setUp(page, freshServer);
    const made = await page.request.post(`${base}/api/v1/backups`);
    const backup = (await made.json()) as { createdAt: number };
    const dateTime = formatDateTime(backup.createdAt, TIME_ZONE);
    await page.goto(`${base}/settings/backups`);
    await page.getByRole('button', { name: fill(text.actionNamed, { dateTime }) }).click();
    const dialog = restoreDialog(page, dateTime);
    await expect(dialog.getByText(fill(text.dataLost, { dateTime }))).toBeVisible();
    expect(await scrollsSideways(page)).toBe(false);

    await confirmRestore(page, dateTime, 'not the password');
    await expect(dialog.getByRole('alert')).toHaveText(text.wrongPassword);
    await expect(dialog.getByLabel(text.password)).toHaveValue('');
    await confirmRestore(page, dateTime, OWNER.password);
    await expect(dialog.getByRole('status')).toHaveText(fill(text.restarting, { dateTime }));

    // Back with the backup's data, the page opens again, and everyone signs in again.
    await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible({ timeout: 60_000 });
    await page.getByLabel(ru.app.auth.signIn.login).fill(OWNER.login);
    await page.getByLabel(ru.app.auth.signIn.password).fill(OWNER.password);
    await page.getByRole('button', { name: ru.app.auth.signIn.submit }).click();
    await expect(heading(page, ru.app.backups.heading)).toBeVisible();
    const list = await page.request.get(`${base}/api/v1/backups`);
    const { lastRestore } = (await list.json()) as { lastRestore: { at: number } };
    await expect(
      page.getByText(
        fill(ru.app.backups.lastRestore.restored, {
          backup: dateTime,
          dateTime: formatDateTime(lastRestore.at, TIME_ZONE),
        }),
      ),
    ).toBeVisible();
  });
});

/** The one backup the list of PAGE's server holds, as the list says, with LAST_RESTORE. */
const BACKUP = {
  name: 'motoservice-2026-12-30T00-00-00.000Z.tar.gz',
  createdAt: Date.UTC(2026, 11, 30),
  size: 1024,
};

function listWithOneBackup(page: Page, lastRestore: object | null) {
  return page.route('**/api/v1/backups', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: {
            backups: [BACKUP],
            lastFailure: null,
            retryAt: null,
            dailyHour: 3,
            keptDaily: 14,
            keptWeekly: 8,
            lastRestore,
          },
        })
      : route.continue(),
  );
}

test('the backups page says how the latest restore failed, and why the server took none', async ({
  page,
}) => {
  const backup = BACKUP;
  const dateTime = formatDateTime(backup.createdAt, TIME_ZONE);
  const failedAt = Date.UTC(2026, 11, 30, 9);
  await listWithOneBackup(page, {
    at: failedAt,
    backupName: backup.name,
    backupCreatedAt: backup.createdAt,
    outcome: 'failed',
    reason: 'failed',
  });
  const refusals: [number, string, Record<string, string>, string][] = [
    [422, 'BACKUP_DAMAGED', {}, text.damaged],
    [422, 'BACKUP_BEFORE_SETUP', {}, text.beforeSetup],
    [507, 'BACKUP_NO_SPACE', {}, text.noSpace],
    [404, 'NOT_FOUND', {}, text.notFound],
    [409, 'CONFLICT', {}, text.pending],
    [429, 'RATE_LIMITED', { 'retry-after': '840' }, plural(14, text.rateLimited)],
    [500, 'INTERNAL', {}, text.failed],
  ];
  let next = 0;
  // The first answer waits, as the server's check of a large backup does.
  let answer!: () => void;
  const checked = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/api/v1/backups/*/restore', async (route) => {
    const [status, code, headers] = refusals[next++] ?? [500, 'INTERNAL', {}];
    if (next === 1) await checked;
    return route.fulfill({ status, headers, json: { error: { code, message: code } } });
  });

  await page.goto('/settings/backups');
  await expect(page.getByRole('alert')).toHaveText(
    fill(ru.app.backups.lastRestore.failed, {
      backup: dateTime,
      dateTime: formatDateTime(failedAt, TIME_ZONE),
    }),
  );
  await page.getByRole('button', { name: fill(text.actionNamed, { dateTime }) }).click();
  const dialog = restoreDialog(page, dateTime);
  await dialog.getByRole('button', { name: text.confirm }).click();
  await expect(dialog.getByText(ru.app.form.required)).toBeVisible();
  for (const [index, [, , , message]] of refusals.entries()) {
    await confirmRestore(page, dateTime, 'any password');
    if (index === 0) {
      await expect(dialog.getByRole('status')).toHaveText(text.checking);
      await expect(dialog.getByRole('button', { name: text.confirming })).toBeDisabled();
      answer();
    }
    await expect(dialog.getByRole('alert')).toHaveText(message);
    await expect(dialog.getByRole('status')).toBeHidden();
  }
  // A lost connection: the server may have taken the request.
  await page.unroute('**/api/v1/backups/*/restore');
  await page.route('**/api/v1/backups/*/restore', (route) => route.abort('connectionrefused'));
  await confirmRestore(page, dateTime, 'any password');
  await expect(dialog.getByRole('alert')).toHaveText(text.unreachable);

  await dialog.getByRole('button', { name: text.cancel }).click();
  await expect(dialog).toBeHidden();
});

test('a user who may manage backups but not restore them gets no restore button', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/session', async (route) => {
    const response = await route.fetch();
    const session = (await response.json()) as { permissions: string[] };
    const permissions = session.permissions.filter((code) => code !== 'backups.restore');
    await route.fulfill({ response, json: { ...session, permissions } });
  });
  await listWithOneBackup(page, null);
  const dateTime = formatDateTime(BACKUP.createdAt, TIME_ZONE);

  await page.goto('/settings/backups');

  await expect(
    page.getByRole('link', { name: fill(ru.app.backups.downloadNamed, { dateTime }) }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: fill(text.actionNamed, { dateTime }) }),
  ).toHaveCount(0);
});
