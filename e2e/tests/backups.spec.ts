import { fill, formatDateTime, plural, ru } from '@motoservice/i18n';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { expect, NEW_PC, setUp, test, TIME_ZONE } from '../fixtures.ts';
import { heading, scrollsSideways } from '../helpers.ts';

/** A backup as POST /api/v1/backups answers with it. */
type Backup = { readonly name: string; readonly createdAt: number; readonly size: number };

/** Answers PAGE's requests to list the backups with LIST, and lets the rest through. */
function listAs(page: Page, list: object) {
  // No restore, unless LIST says otherwise.
  const json = { lastRestore: null, ...list };
  return page.route('**/api/v1/backups', (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json }) : route.continue(),
  );
}

/** Answers PAGE's requests to make a backup with an error the server could have sent. */
function refuseCreating(page: Page, status: number, code: string) {
  return page.route('**/api/v1/backups', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status, json: { error: { code, message: code } } })
      : route.continue(),
  );
}

test.describe('on a server of its own', () => {
  // A backup made now replaces any earlier one of that day, so on the shared server the run at the
  // other width could take this run's backup away before it downloads.
  test.use({ storageState: NEW_PC, signedIn: false });

  test('the owner makes a backup now and downloads it', async ({ page, freshServer }) => {
    test.setTimeout(90_000);
    await setUp(page, freshServer);
    await page.goto(`${freshServer.baseURL}/settings`);
    await page.getByRole('link', { name: ru.app.settings.backups }).click();
    await expect(heading(page, ru.app.backups.heading)).toBeVisible();
    await expect(page.getByText(ru.app.backups.empty)).toBeVisible();
    await expect(page.getByText(ru.app.backups.downloadWarning)).toBeVisible();

    const answered = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/v1/backups') && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: ru.app.backups.create }).click();
    const response = await answered;
    expect(response.status()).toBe(200);
    const backup = (await response.json()) as Backup;
    const dateTime = formatDateTime(backup.createdAt, TIME_ZONE);

    await expect(page.getByRole('status')).toHaveText(fill(ru.app.backups.created, { dateTime }));
    const row = page
      .getByRole('list', { name: ru.app.backups.listLabel })
      .getByRole('listitem')
      .filter({ has: page.locator(`a[download="${backup.name}"]`) });
    const link = row.getByRole('link', { name: fill(ru.app.backups.downloadNamed, { dateTime }) });
    await expect(link).toBeVisible();
    expect(await scrollsSideways(page)).toBe(false);

    const downloading = page.waitForEvent('download');
    await link.click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe(backup.name);
    const archive = await readFile(await download.path());
    // A gzip file, as the server made it.
    expect([...archive.subarray(0, 2)]).toEqual([0x1f, 0x8b]);
    expect(archive.length).toBe(backup.size);
  });
});

test('the schedule, and the latest failure with when the server tries again', async ({ page }) => {
  const failedAt = Date.UTC(2026, 11, 30, 0, 5);
  const retryAt = failedAt + 3_600_000;
  await listAs(page, {
    backups: [],
    lastFailure: { at: failedAt, reason: 'check-failed' },
    retryAt,
    dailyHour: 3,
    keptDaily: 14,
    keptWeekly: 8,
  });
  await page.goto('/settings/backups');

  const schedule = fill(ru.app.backups.schedule, {
    time: '03:00',
    days: plural(14, ru.app.backups.days),
    weeks: plural(8, ru.app.backups.weeks),
  });
  await expect(page.getByText(schedule, { exact: true })).toBeVisible();
  const failure = page.getByRole('alert');
  await expect(failure).toContainText(
    fill(ru.app.backups.lastFailure, {
      dateTime: formatDateTime(failedAt, TIME_ZONE),
      reason: ru.app.backups.reasons.checkFailed,
    }),
  );
  await expect(failure).toContainText(
    fill(ru.app.backups.retryAt, { dateTime: formatDateTime(retryAt, TIME_ZONE) }),
  );
  await expect(page.getByText(ru.app.backups.empty)).toBeVisible();
  expect(await scrollsSideways(page)).toBe(false);
});

test('a backup that fails says why, and one cut off by the network never shows as made', async ({
  page,
}) => {
  await page.goto('/settings/backups');
  await expect(heading(page, ru.app.backups.heading)).toBeVisible();
  const create = page.getByRole('button', { name: ru.app.backups.create });

  await refuseCreating(page, 507, 'BACKUP_NO_SPACE');
  await create.click();
  await expect(page.getByText(ru.app.backups.createFailed.noSpace)).toBeVisible();
  await expect(page.getByRole('status')).toHaveCount(0);

  await page.unroute('**/api/v1/backups');
  await refuseCreating(page, 500, 'BACKUP_CHECK_FAILED');
  await create.click();
  await expect(page.getByText(ru.app.backups.createFailed.checkFailed)).toBeVisible();

  await page.unroute('**/api/v1/backups');
  await page.route('**/api/v1/backups', (route) =>
    route.request().method() === 'POST' ? route.abort('connectionreset') : route.continue(),
  );
  await create.click();
  await expect(page.getByText(ru.app.backups.createFailed.unreachable)).toBeVisible();
  await expect(page.getByRole('status')).toHaveCount(0);
});
