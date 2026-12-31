import { fill, formatDateTime, ru } from '@motoservice/i18n';
import { readFile } from 'node:fs/promises';
import { expect, test } from '../fixtures.ts';
import { heading, scrollsSideways } from '../helpers.ts';

/** A backup as POST /api/v1/backups answers with it. */
type Backup = { readonly name: string; readonly createdAt: number; readonly size: number };

// The shared server's workshop time zone (global.setup.ts).
const TIME_ZONE = 'Europe/Moscow';

test('the owner makes a backup now and downloads it', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/settings');
  await page.getByRole('link', { name: ru.app.settings.backups }).click();
  await expect(heading(page, ru.app.backups.heading)).toBeVisible();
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
  const list = page.getByRole('list', { name: ru.app.backups.listLabel });
  const link = list.getByRole('link', { name: fill(ru.app.backups.downloadNamed, { dateTime }) });
  await expect(link.first()).toBeVisible();
  expect(await scrollsSideways(page)).toBe(false);

  const downloading = page.waitForEvent('download');
  await list
    .getByRole('listitem')
    .filter({ has: page.locator(`a[download="${backup.name}"]`) })
    .getByRole('link')
    .click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(backup.name);
  const archive = await readFile(await download.path());
  // A gzip file, as the server made it.
  expect([...archive.subarray(0, 2)]).toEqual([0x1f, 0x8b]);
  expect(archive.length).toBe(backup.size);
});

test('a backup that fails says why, and one cut off by the network never shows as made', async ({
  page,
}) => {
  await page.goto('/settings/backups');
  await expect(heading(page, ru.app.backups.heading)).toBeVisible();
  const create = page.getByRole('button', { name: ru.app.backups.create });

  await page.route('**/api/v1/backups', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 507,
          contentType: 'application/json',
          json: { error: { code: 'BACKUP_NO_SPACE', message: 'BACKUP_NO_SPACE' } },
        })
      : route.continue(),
  );
  await create.click();
  await expect(page.getByText(ru.app.backups.createFailed.noSpace)).toBeVisible();
  await expect(page.getByRole('status')).toHaveCount(0);

  await page.unroute('**/api/v1/backups');
  await page.route('**/api/v1/backups', (route) =>
    route.request().method() === 'POST' ? route.abort('connectionreset') : route.continue(),
  );
  await create.click();
  await expect(page.getByText(ru.app.backups.createFailed.unreachable)).toBeVisible();
  await expect(page.getByRole('status')).toHaveCount(0);
});
