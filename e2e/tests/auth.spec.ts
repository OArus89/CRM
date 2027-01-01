import { plural, ru } from '@motoservice/i18n';
import type { Page } from '@playwright/test';
import { expect, NEW_PC, OWNER, test } from '../fixtures.ts';
import { heading, scan, scrollsSideways, userPanel } from '../helpers.ts';

/** The sign-out button, in the sidebar or, on a narrow screen, the menu. */
async function signOutButton(page: Page) {
  return (await userPanel(page)).getByRole('button', { name: ru.app.auth.signOut.action });
}

async function signInWith(page: Page, password: string) {
  await page.getByLabel(ru.app.auth.signIn.login).fill(OWNER.login);
  await page.getByLabel(ru.app.auth.signIn.password).fill(password);
  await page.getByRole('button', { name: ru.app.auth.signIn.submit }).click();
}

test.describe('a PC that is not paired', () => {
  test.use({ storageState: NEW_PC, signedIn: false });

  test('signs in with a login and password, which pairs it, and opens the page asked for', async ({
    page,
  }) => {
    await page.goto('/work-orders');

    await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();
    await expect(page.getByRole('navigation')).toHaveCount(0);
    expect(await scrollsSideways(page)).toBe(false);

    await signInWith(page, OWNER.password);

    await expect(heading(page, ru.app.sections.workOrders)).toBeVisible();
    // Paired, the PC keeps its device cookie for the next sign-in.
    const cookies = await page.context().cookies();
    expect(cookies.map(({ name }) => name).sort()).toEqual([
      'motoservice_device',
      'motoservice_session',
    ]);
  });
});

test.describe('signing in', () => {
  test.use({ signedIn: false });

  test('a wrong password says so; the right one opens the page asked for, signed in', async ({
    page,
  }) => {
    await page.goto('/work-orders');
    await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();
    expect(await scrollsSideways(page)).toBe(false);
    // The server's refusal, without a real wrong guess: those count against the paired PC that
    // every test shares. The setup test makes a real one, on a server of its own.
    await page.route(
      '**/api/v1/auth/sign-in',
      (route) =>
        route.fulfill({
          status: 401,
          json: { error: { code: 'INVALID_CREDENTIALS', message: 'Wrong login or password' } },
        }),
      { times: 1 },
    );

    await signInWith(page, 'not-the-password');

    await expect(page.getByRole('alert')).toHaveText(ru.app.auth.signIn.invalid);
    await expect(page.getByLabel(ru.app.auth.signIn.login)).toHaveValue(OWNER.login);
    await expect(page.getByLabel(ru.app.auth.signIn.password)).toHaveValue('');
    await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();

    await signInWith(page, OWNER.password);

    await expect(heading(page, ru.app.sections.workOrders)).toBeVisible();
    const panel = await userPanel(page);
    await expect(panel.getByText(OWNER.displayName)).toBeVisible();
    await expect(panel.getByRole('button', { name: ru.app.auth.signOut.action })).toBeVisible();
  });

  test('too many tries says how long to wait', async ({ page }) => {
    await page.route('**/api/v1/auth/sign-in', (route) =>
      route.fulfill({
        status: 429,
        headers: { 'retry-after': '840' },
        json: { error: { code: 'RATE_LIMITED', message: 'Too many failed sign-ins' } },
      }),
    );
    await page.goto('/');

    await signInWith(page, OWNER.password);

    await expect(page.getByRole('alert')).toHaveText(plural(14, ru.app.auth.signIn.rateLimited));
    await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();
  });

  test('a server that fails says so, and the page asks again by itself', async ({ page }) => {
    // The first answer and its one retry fail, as a server that has just started might.
    let failures = 0;
    await page.route('**/api/v1/auth/session', (route) => {
      if (failures >= 2) return route.fallback();
      failures += 1;
      return route.fulfill({
        status: 500,
        json: { error: { code: 'INTERNAL', message: 'Something broke' } },
      });
    });

    await page.goto('/');

    await expect(heading(page, ru.app.connection.failing)).toBeVisible();
    await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible({ timeout: 10_000 });
  });

  test('a lost connection says so, and nothing looks signed in', async ({ page }) => {
    await page.goto('/');
    await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();
    await page.route('**/api/v1/auth/sign-in', (route) => route.abort('connectionrefused'));

    await signInWith(page, OWNER.password);

    await expect(page.getByRole('alert')).toHaveText(ru.app.auth.signIn.unreachable);
    await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();
    await expect(page.getByLabel(ru.app.auth.signIn.login)).toHaveValue(OWNER.login);
  });
});

test.describe('signed in', () => {
  test('signing out shows the sign-in screen, and the session is over', async ({ page }) => {
    await page.goto('/');
    await expect(heading(page, ru.app.sections.home)).toBeVisible();

    await (await signOutButton(page)).click();

    await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();
    await page.reload();
    await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();
  });

  test('signing out holds against an answer the page asked for before', async ({ page }) => {
    await page.goto('/');
    await expect(heading(page, ru.app.sections.home)).toBeVisible();
    // The page asks where it stands, as when its window comes back into view, and the server's
    // answer, signed in, is held back until after signing out.
    let arrived = (): void => undefined;
    const inFlight = new Promise<void>((resolve) => (arrived = resolve));
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    let delivered = (): void => undefined;
    const done = new Promise<void>((resolve) => (delivered = resolve));
    await page.route(
      '**/api/v1/auth/session',
      async (route) => {
        const response = await route.fetch();
        arrived();
        await released;
        // The page may have given up on it, as it should.
        await route.fulfill({ response }).catch(() => undefined);
        delivered();
      },
      { times: 1 },
    );
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await inFlight;

    await (await signOutButton(page)).click();
    await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();

    release();
    await done;
    // Time for an answer that landed to show; nothing should.
    await page.waitForTimeout(500);
    await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();
  });

  test('a lost connection keeps the user signed in, and says so', async ({ page }) => {
    await page.goto('/');
    await expect(heading(page, ru.app.sections.home)).toBeVisible();
    await page.route('**/api/v1/auth/sign-out', (route) => route.abort('connectionrefused'));

    await (await signOutButton(page)).click();

    await expect(page.getByText(ru.app.auth.signOut.failed)).toBeVisible();
    await expect(heading(page, ru.app.sections.home)).toBeVisible();
  });

  test('a PC whose pairing ends drops the page, and keeps nothing of it for later', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(heading(page, ru.app.sections.home)).toBeVisible();
    // The owner revokes the PC (architecture §7.5): every request that needs it is refused.
    const refusal = { code: 'DEVICE_NOT_PAIRED', message: 'This device is not paired' };
    await page.route('**/api/v1/auth/session', (route) =>
      route.fulfill({ status: 401, json: { error: refusal } }),
    );
    await page.route('**/api/v1/scan/resolve', (route) =>
      route.fulfill({ status: 401, json: { error: refusal } }),
    );

    await scan(page, 'MS1:wo:0194b3a0');

    // Signing in pairs it again: the sign-in screen, not the last user's page.
    await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();
    await expect(page.getByText(OWNER.displayName)).toHaveCount(0);
    await expect(page.getByLabel(ru.app.auth.signIn.login)).toHaveValue('');
  });

  test('a session that ends asks to sign in again over the page, which keeps what was typed', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(heading(page, ru.app.sections.home)).toBeVisible();
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.id = 'draft';
      document.querySelector('main')?.append(input);
    });
    await page.locator('#draft').fill('typed before the session ended');

    // The session ends on the server; the next request that needs it finds out.
    await page.request.post('/api/v1/auth/sign-out');
    await page.locator('#draft').blur();
    await scan(page, 'MS1:wo:0194b3a0');

    const dialog = page.getByRole('dialog', { name: ru.app.auth.sessionEnded.heading });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel(ru.app.auth.signIn.login).fill(OWNER.login);
    await dialog.getByLabel(ru.app.auth.signIn.password).fill(OWNER.password);
    await dialog.getByRole('button', { name: ru.app.auth.signIn.submit }).click();

    await expect(dialog).toHaveCount(0);
    await expect(page.locator('#draft')).toHaveValue('typed before the session ended');
    await expect(heading(page, ru.app.sections.home)).toBeVisible();
  });
});
