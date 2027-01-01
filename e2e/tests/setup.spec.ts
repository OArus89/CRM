import { ru } from '@motoservice/i18n';
import type { Page } from '@playwright/test';
import { ADMIN, expect, NEW_PC, test } from '../fixtures.ts';
import { heading, scrollsSideways, userPanel } from '../helpers.ts';

// A new browser on a server of the test's own, in a time zone the server's isn't in.
test.use({ storageState: NEW_PC, signedIn: false, timezoneId: 'Asia/Yekaterinburg' });

const OWNER = { displayName: 'Ivan Petrov', login: 'Ivan.Petrov', password: 'owner-password-1' };

async function signIn(page: Page, login: string, password: string) {
  await page.getByLabel(ru.app.auth.signIn.login).fill(login);
  await page.getByLabel(ru.app.auth.signIn.password).fill(password);
  await page.getByRole('button', { name: ru.app.auth.signIn.submit }).click();
}

test('a new server lets the owner in as admin / admin, and asks for a password of their own first, through a lost answer', async ({
  page,
  freshServer,
}) => {
  test.setTimeout(90_000);
  await page.goto(`${freshServer.baseURL}/`);
  // The sign-in page says how to sign in to a new server.
  await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();
  await expect(page.getByText(ru.app.auth.signIn.defaultOwner)).toBeVisible();
  expect(await scrollsSideways(page)).toBe(false);

  await signIn(page, ADMIN.login, ADMIN.password);

  // Nothing but the setup: the browser's own time zone suggested, the rest as the server named it,
  // and the keyboard at the new password.
  await expect(heading(page, ru.app.setup.heading)).toBeVisible();
  await expect(page.getByLabel(ru.app.setup.workshop.timezone)).toHaveValue('Asia/Yekaterinburg');
  await expect(page.getByLabel(ru.app.setup.workshop.name)).toHaveValue('MotoService');
  await expect(page.getByLabel(ru.app.setup.owner.login)).toHaveValue(ADMIN.login);
  await expect(page.getByLabel(ru.app.setup.owner.password, { exact: true })).toBeFocused();
  expect(await scrollsSideways(page)).toBe(false);
  // Nor does the API serve anything else until then.
  const devices = await page.request.get(`${freshServer.baseURL}/api/v1/devices`);
  expect(devices.status()).toBe(403);

  // The page checks the fields before sending anything: a short password, then two that differ.
  const password = page.getByLabel(ru.app.setup.owner.password, { exact: true });
  await password.fill('short');
  await page.getByRole('button', { name: ru.app.setup.submit }).click();
  await expect(page.getByText(ru.app.setup.passwordTooShort)).toBeVisible();
  await expect(password).toBeFocused();
  await password.fill(OWNER.password);
  await page.getByLabel(ru.app.setup.owner.passwordAgain).fill('something-else');
  await page.getByRole('button', { name: ru.app.setup.submit }).click();
  await expect(page.getByText(ru.app.setup.passwordMismatch)).toBeVisible();
  await page.getByLabel(ru.app.setup.owner.passwordAgain).fill(OWNER.password);
  await page.getByLabel(ru.app.setup.owner.displayName).fill(OWNER.displayName);
  await page.getByLabel(ru.app.setup.owner.login).fill(OWNER.login);
  await page.getByLabel(ru.app.setup.workshop.name).fill('Moto Garage');

  // The server finishes the setup, but its answer never reaches the browser.
  let finishes = 0;
  await page.route('**/api/v1/setup/finish', async (route) => {
    finishes += 1;
    if (finishes > 1) return route.fallback();
    await route.fetch();
    return route.abort('connectionreset');
  });
  await page.getByRole('button', { name: ru.app.setup.submit }).click();
  await expect(page.getByRole('alert')).toHaveText(ru.app.setup.unreachable);
  // What was typed stays.
  await expect(page.getByLabel(ru.app.setup.workshop.name)).toHaveValue('Moto Garage');

  // Sent again, it is finished already: the page asks where the PC stands, and the CRM opens.
  await page.getByRole('button', { name: ru.app.setup.submit }).click();
  await expect(heading(page, ru.app.sections.home)).toBeVisible();
  expect(finishes).toBe(2);

  // Signed in as the owner, and still after a reload.
  await page.reload();
  await expect(heading(page, ru.app.sections.home)).toBeVisible();
  const panel = await userPanel(page);
  await expect(panel.getByText(OWNER.displayName)).toBeVisible();
  // The setup is done: the server waits for none any more.
  const state = await page.request.get(`${freshServer.baseURL}/api/v1/setup`);
  expect(await state.json()).toEqual({ needed: false, safeMode: false });

  // Signed out, the page no longer offers admin / admin, which no longer signs anyone in.
  await panel.getByRole('button', { name: ru.app.auth.signOut.action }).click();
  await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();
  await expect(page.getByText(ru.app.auth.signIn.defaultOwner)).toBeHidden();
  await signIn(page, ADMIN.login, ADMIN.password);
  await expect(page.getByRole('alert')).toHaveText(ru.app.auth.signIn.invalid);
  await signIn(page, OWNER.login, OWNER.password);
  await expect(heading(page, ru.app.sections.home)).toBeVisible();
});
