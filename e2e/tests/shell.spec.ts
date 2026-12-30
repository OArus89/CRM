import { ru } from '@motoservice/i18n';
import { expect, test, type Page } from '@playwright/test';

/** The menu of spec §4, in its order, with the address of each section. */
const SECTIONS = [
  ['/', ru.app.sections.home],
  ['/work-orders', ru.app.sections.workOrders],
  ['/calendar', ru.app.sections.calendar],
  ['/clients', ru.app.sections.clients],
  ['/vehicles', ru.app.sections.vehicles],
  ['/inventory', ru.app.sections.inventory],
  ['/sales', ru.app.sections.sales],
  ['/storage', ru.app.sections.storage],
  ['/finance', ru.app.sections.finance],
  ['/reports', ru.app.sections.reports],
  ['/settings', ru.app.sections.settings],
] as const;

const CODE = 'MS1:wo:0194b3a0';

/** Below Tailwind's lg breakpoint, the menu is behind a button. */
const narrow = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 1024;

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

/**
 * Types TEXT and Enter as a USB scanner does: every key within a millisecond, as a US keyboard
 * sends it. The events are made in the page, so that a slow CI machine can't space them out.
 * Returns, for each key, whether the page let it act: false where it was kept from acting.
 */
async function scan(page: Page, text: string): Promise<boolean[]> {
  return page.evaluate((characters) => {
    const target = document.activeElement ?? document.body;
    const press = (key: string, code: string, shiftKey: boolean) =>
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key, code, shiftKey, bubbles: true, cancelable: true }),
      );
    const acted = Array.from(characters, (character) => {
      if (character === ':') return press(character, 'Semicolon', true);
      if (character === ' ') return press(character, 'Space', false);
      if (/\d/.test(character)) return press(character, `Digit${character}`, false);
      return press(
        character,
        `Key${character.toUpperCase()}`,
        character !== character.toLowerCase(),
      );
    });
    return [...acted, press('Enter', 'Enter', false)];
  }, text);
}

/** Records the codes the page sends to scan/resolve, and answers with one work order. */
async function answerScans(page: Page): Promise<string[]> {
  const codes: string[] = [];
  await page.route('**/api/v1/scan/resolve', async (route) => {
    codes.push((route.request().postDataJSON() as { code: string }).code);
    await route.fulfill({
      json: {
        kind: 'workshop_label',
        matches: [{ entity: 'work_order', id: '0194b3a0', title: 'WO-0194' }],
      },
    });
  });
  return codes;
}

test('every section of the menu opens its page', async ({ page }) => {
  await page.goto('/settings/about');

  for (const [path, label] of SECTIONS) {
    if (narrow(page)) await page.getByRole('button', { name: ru.app.menu.open }).click();
    await page
      .getByRole('navigation', { name: ru.app.menu.label })
      .getByRole('link', { name: label, exact: true })
      .click();

    await expect(heading(page, label)).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(path);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
});

test('no section scrolls sideways', async ({ page }) => {
  for (const [path, label] of [...SECTIONS, ['/settings/about', ru.app.settings.about] as const]) {
    await page.goto(path);
    await expect(heading(page, label)).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
});

test('on a narrow screen, the menu opens over the page and closes on Escape', async ({ page }) => {
  test.skip(!narrow(page), 'A PC shows the menu as a sidebar');
  await page.goto('/');
  const menuButton = page.getByRole('button', { name: ru.app.menu.open });

  await menuButton.click();
  await expect(page.getByRole('dialog', { name: ru.app.menu.label })).toBeVisible();
  await page.keyboard.press('Escape');

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(menuButton).toBeFocused();
});

test('a printed page shows its content without the menu or the header', async ({ page }) => {
  await page.goto('/settings/about');
  await page.emulateMedia({ media: 'print' });

  await expect(heading(page, ru.app.settings.about)).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await expect(page.getByRole('link', { name: ru.app.brand })).toHaveCount(0);
  await expect(page.getByRole('button', { name: ru.app.menu.open })).toHaveCount(0);
});

test('a scanner’s burst of keys is resolved, and the same keys typed by a person are not', async ({
  page,
}) => {
  const codes = await answerScans(page);
  await page.goto('/');
  await expect(heading(page, ru.app.sections.home)).toBeVisible();

  await page.keyboard.type(CODE, { delay: 100 });
  await page.keyboard.press('Enter');
  await scan(page, CODE);

  const result = page.getByRole('status', { name: ru.app.scan.heading });
  await expect(result).toContainText(CODE);
  await expect(result).toContainText(ru.app.scan.kinds.workshop_label);
  await expect(result).toContainText('WO-0194');
  expect(codes).toEqual([CODE]);

  await result.getByRole('button', { name: ru.app.scan.dismiss }).click();
  await expect(result).toHaveCount(0);
});

test('a scan into a text field stays typing there, unless the field is scan-aware', async ({
  page,
}) => {
  const codes = await answerScans(page);
  await page.goto('/');
  await expect(heading(page, ru.app.sections.home)).toBeVisible();
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'field';
    document.querySelector('main')?.append(input);
  });
  await page.locator('#field').focus();

  const typed = await scan(page, CODE);
  await expect(page.getByRole('status', { name: ru.app.scan.heading })).toHaveCount(0);
  expect(typed.every(Boolean)).toBe(true);

  await page.locator('#field').evaluate((input) => input.setAttribute('data-scan-input', ''));
  const scanned = await scan(page, CODE);
  await expect(page.getByRole('status', { name: ru.app.scan.heading })).toContainText(CODE);
  expect(codes).toEqual([CODE]);
  // The field gets the characters, and clears them itself; the Enter submits nothing.
  expect(scanned).toEqual([...Array<boolean>(CODE.length).fill(true), false]);
});

test('the keys of a scan never act on the focused control', async ({ page }) => {
  const codes = await answerScans(page);
  await page.goto('/');
  await expect(heading(page, ru.app.sections.home)).toBeVisible();
  await page.evaluate(() => {
    const button = document.createElement('button');
    button.id = 'focused';
    document.querySelector('main')?.append(button);
  });
  await page.locator('#focused').focus();

  const acted = await scan(page, 'AB 12345');

  // All but the first, which comes before anything can tell it from a key pressed by hand. A
  // space let through would press the button.
  expect(acted).toEqual([true, ...Array<boolean>(8).fill(false)]);
  expect(codes).toEqual(['AB 12345']);
});

test('a scan the server refuses says why, and keeps the code', async ({ page }) => {
  // No sign-in exists yet, so the server refuses every scan (packages/api, access.ts).
  await page.goto('/');
  await expect(heading(page, ru.app.sections.home)).toBeVisible();

  await scan(page, CODE);

  const result = page.getByRole('status', { name: ru.app.scan.heading });
  await expect(result).toContainText(ru.app.scan.unauthenticated);
  await expect(result).toContainText(CODE);
});
