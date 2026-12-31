import { fill, ru } from '@motoservice/i18n';
import type { Page } from '@playwright/test';
import { expect, NEW_PC, test } from '../fixtures.ts';
import { heading, scrollsSideways, userPanel } from '../helpers.ts';

// A new browser on a server of the test's own, in a time zone the server's isn't in.
test.use({ storageState: NEW_PC, signedIn: false, timezoneId: 'Asia/Yekaterinburg' });

const OWNER = { displayName: 'Ivan Petrov', login: 'Ivan.Petrov', password: 'owner-password-1' };

const step = (page: Page, number: number) =>
  expect(page.getByText(fill(ru.app.setup.step, { step: number, total: 3 }))).toBeVisible();

async function next(page: Page) {
  await page.getByRole('button', { name: ru.app.setup.next }).click();
}

test('the setup wizard sets up a new server, through a lost answer, and gives the recovery code once', async ({
  page,
  freshServer,
}) => {
  test.setTimeout(90_000);
  await page.goto(`${freshServer.baseURL}/`);
  await expect(heading(page, ru.app.setup.heading)).toBeVisible();
  expect(await scrollsSideways(page)).toBe(false);

  // Step 1: a wrong code first, typed as a person might, in lowercase and without hyphens.
  await step(page, 1);
  await next(page);
  await expect(page.getByText(ru.app.setup.code.incomplete)).toBeVisible();
  const codeField = page.getByLabel(ru.app.setup.code.label);
  await codeField.fill('zzzzyyyyxxxx');
  await expect(codeField).toHaveValue('ZZZZ-YYYY-XXXX');
  await next(page);

  // Step 2: the browser's own time zone is suggested.
  await step(page, 2);
  await expect(page.getByLabel(ru.app.setup.workshop.timezone)).toHaveValue('Asia/Yekaterinburg');
  await next(page);
  await expect(page.getByText(ru.app.form.required)).toHaveCount(2);
  // The first field with a mistake has the focus, and typing there stays there, key after key.
  const workshopName = page.getByLabel(ru.app.setup.workshop.name);
  await expect(workshopName).toBeFocused();
  await page.keyboard.type('Moto Garage');
  await expect(workshopName).toHaveValue('Moto Garage');
  await expect(page.getByLabel(ru.app.setup.workshop.device)).toHaveValue('');
  await page.getByLabel(ru.app.setup.workshop.device).fill('Front desk');
  await next(page);

  // Step 3: the passwords must match, which the page checks before sending anything.
  await step(page, 3);
  await page.getByLabel(ru.app.setup.owner.displayName).fill(OWNER.displayName);
  await page.getByLabel(ru.app.setup.owner.login).fill(OWNER.login);
  await page.getByLabel(ru.app.setup.owner.password, { exact: true }).fill(OWNER.password);
  await page.getByLabel(ru.app.setup.owner.passwordAgain).fill('something-else');
  await page.getByRole('button', { name: ru.app.setup.submit }).click();
  await expect(page.getByText(ru.app.setup.passwordMismatch)).toBeVisible();
  await page.getByLabel(ru.app.setup.owner.passwordAgain).fill(OWNER.password);
  await page.getByRole('button', { name: ru.app.setup.submit }).click();

  // The server refuses the code: back at step 1, which says so and keeps the rest.
  await step(page, 1);
  await expect(page.getByText(ru.app.setup.code.wrong)).toBeVisible();
  await codeField.fill(freshServer.code.toLowerCase().replaceAll('-', ''));
  await expect(codeField).toHaveValue(freshServer.code);
  await next(page);
  await expect(page.getByLabel(ru.app.setup.workshop.name)).toHaveValue('Moto Garage');
  await next(page);

  // The server sets itself up, but its answer never reaches the browser.
  let setups = 0;
  await page.route('**/api/v1/setup', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    setups += 1;
    if (setups > 1) return route.fallback();
    await route.fetch();
    return route.abort('connectionreset');
  });
  await page.getByRole('button', { name: ru.app.setup.submit }).click();
  await expect(page.getByRole('alert')).toHaveText(ru.app.setup.unreachable);
  expect(setups).toBe(1);

  // Sent again, the setup replaces the one whose answer was lost. Then the PC's first request
  // with what it got reaches the server, which takes the setup as done, but its answer is lost.
  let confirmations = 0;
  await page.route('**/api/v1/auth/session', async (route) => {
    confirmations += 1;
    if (confirmations > 1) return route.fallback();
    await route.fetch();
    return route.abort('connectionreset');
  });
  await page.getByRole('button', { name: ru.app.setup.submit }).click();
  await expect(page.getByRole('alert')).toHaveText(ru.app.setup.unconfirmed);
  expect([setups, confirmations]).toEqual([2, 1]);
  // What the setup was sent with can't change now.
  await expect(page.getByLabel(ru.app.setup.owner.displayName)).toBeDisabled();
  await expect(page.getByRole('button', { name: ru.app.setup.back })).toBeDisabled();

  // Sent again, only the session is asked for, and the recovery code of the setup shows.
  await page.getByRole('button', { name: ru.app.setup.submit }).click();

  await expect(heading(page, ru.app.setup.recovery.title)).toBeVisible();
  expect([setups, confirmations]).toEqual([2, 2]);
  const RECOVERY_CODE = /^[0-9A-Z]{4}(?:-[0-9A-Z]{4}){4}$/;
  const recoveryCode = page.getByRole('main').getByText(RECOVERY_CODE);
  await expect(recoveryCode).toBeVisible();
  const continueButton = page.getByRole('button', { name: ru.app.setup.recovery.continue });
  await expect(continueButton).toBeDisabled();
  expect(await scrollsSideways(page)).toBe(false);

  // Its sheet prints alone, with the code.
  const code = await recoveryCode.textContent();
  await page.emulateMedia({ media: 'print' });
  const sheet = page.getByRole('article');
  await expect(
    sheet.getByRole('heading', { name: ru.app.setup.recovery.sheetTitle }),
  ).toBeVisible();
  await expect(sheet.getByText('Moto Garage')).toBeVisible();
  await expect(sheet.getByText('ivan.petrov')).toBeVisible();
  await expect(sheet.getByText(code ?? '', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: ru.app.setup.recovery.print })).toBeHidden();
  await page.emulateMedia({ media: 'screen' });

  await page.getByLabel(ru.app.setup.recovery.saved).check();
  await continueButton.click();

  // Signed in as the owner, and still after a reload: the browser kept the second answer's cookies.
  await expect(heading(page, ru.app.sections.home)).toBeVisible();
  await page.reload();
  await expect(heading(page, ru.app.sections.home)).toBeVisible();
  const panel = await userPanel(page);
  await expect(panel.getByText(OWNER.displayName)).toBeVisible();
  // The setup is done: the server waits for none any more.
  const state = await page.request.get(`${freshServer.baseURL}/api/v1/setup`);
  expect(await state.json()).toEqual({ needed: false, safeMode: false });

  // Signing out, then in again on the PC the setup paired, with a wrong password first.
  await panel.getByRole('button', { name: ru.app.auth.signOut.action }).click();
  await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible();
  await page.getByLabel(ru.app.auth.signIn.login).fill(OWNER.login);
  await page.getByLabel(ru.app.auth.signIn.password).fill('not-the-password');
  await page.getByRole('button', { name: ru.app.auth.signIn.submit }).click();
  await expect(page.getByRole('alert')).toHaveText(ru.app.auth.signIn.invalid);
  await page.getByLabel(ru.app.auth.signIn.password).fill(OWNER.password);
  await page.getByRole('button', { name: ru.app.auth.signIn.submit }).click();
  await expect(heading(page, ru.app.sections.home)).toBeVisible();
});
