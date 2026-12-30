import { ru } from '@motoservice/i18n';
import { expect, test, type Page } from '@playwright/test';

/** Collects the page's console errors, such as a script blocked by the CSP. */
function consoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

test('the server serves the web client, which shows the server status', async ({
  page,
  request,
}) => {
  const errors = consoleErrors(page);
  const meta = (await (await request.get('/api/v1/meta')).json()) as {
    serverVersion: string;
    latestAppVersionName: string;
    latestAppSha256: string;
  };

  await page.goto('/');

  await expect(page.getByRole('heading', { name: ru.app.status.heading })).toBeVisible();
  await expect(page.getByText(meta.serverVersion, { exact: true })).toBeVisible();
  // The trusted SHA-256 of the app the bootstrap page offers over plain HTTP (architecture §7.4).
  await expect(page.getByText(meta.latestAppVersionName, { exact: true })).toBeVisible();
  await expect(
    page.getByText(meta.latestAppSha256.replace(/(.{4})(?!$)/g, '$1 '), { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(ru.app.connection.lost)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a client-side route loads the app, and an unknown one shows the not-found page', async ({
  page,
}) => {
  const response = await page.goto('/no/such/page');

  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: ru.app.notFound.heading })).toBeVisible();
  await page.getByRole('link', { name: ru.app.notFound.backHome }).click();
  await expect(page.getByRole('heading', { name: ru.app.status.heading })).toBeVisible();
});

test('a lost connection shows the banner instead of the server data', async ({ page }) => {
  await page.route('**/api/v1/meta', (route) => route.abort('connectionrefused'));

  await page.goto('/');

  await expect(page.getByRole('alert')).toContainText(ru.app.connection.lost);
  await expect(page.getByText(ru.app.status.unavailable)).toBeVisible();
});

test('the page fits the screen without sideways scrolling', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: ru.app.status.heading })).toBeVisible();

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
