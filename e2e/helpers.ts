// Page helpers the specs share.
import { ru } from '@motoservice/i18n';
import type { Page } from '@playwright/test';
import { narrow } from './fixtures.ts';

/** The page's title: its one level-one heading. */
export const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

/**
 * Types TEXT and Enter as a USB scanner does: every key within a millisecond, as a US keyboard
 * sends it. The events are made in the page, so that a slow CI machine can't space them out.
 * Returns, for each key, whether the page let it act: false where it was kept from acting.
 */
export async function scan(page: Page, text: string): Promise<boolean[]> {
  return page.evaluate((characters) => {
    const target = document.activeElement ?? document.body;
    const press = (key: string, code: string, shiftKey: boolean) =>
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key, code, shiftKey, bubbles: true, cancelable: true }),
      );
    const acted = Array.from(characters, (character) => {
      if (character === ':') return press(character, 'Semicolon', true);
      if (character === ' ') return press(character, 'Space', false);
      if (character === '-') return press(character, 'Minus', false);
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

/**
 * Where the shell shows who is signed in, and the sign-out button: the sidebar, or on a narrow
 * screen the menu, which this opens.
 */
export async function userPanel(page: Page) {
  if (!narrow(page)) return page.getByRole('complementary');
  await page.getByRole('button', { name: ru.app.menu.open }).click();
  return page.getByRole('dialog', { name: ru.app.menu.label });
}

/** Whether the page is wider than the window, so that it would scroll sideways. */
export function scrollsSideways(page: Page): Promise<boolean> {
  return page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
}
