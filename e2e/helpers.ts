// Page helpers the specs share.
import { ru } from '@motoservice/i18n';
import type { Locator, Page, Response } from '@playwright/test';
import { narrow } from './fixtures.ts';

/** The page's title: its one level-one heading. */
export const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

/** The server's answer to the page's next request of METHOD to PATH. */
export function answerTo(page: Page, method: string, path: string): Promise<Response> {
  return page.waitForResponse(
    (response) =>
      response.request().method() === method && new URL(response.url()).pathname === path,
  );
}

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
 * Loses the answers to the requests of METHOD to the addresses MATCHES picks, as a dropped
 * connection loses them: the server gets each and acts on it, and the page hears nothing back
 * until the returned function is called, then the connection fails. Undo it with page.unroute.
 */
export async function loseAnswers(
  page: Page,
  matches: (url: URL) => boolean,
  method: string,
): Promise<() => void> {
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(matches, async (route) => {
    if (route.request().method() !== method) return route.continue();
    await route.fetch();
    await answered;
    return route.abort('failed');
  });
  return answer;
}

/**
 * Holds back the answers to the requests of METHOD to the addresses MATCHES picks, as a connection
 * that hangs holds them: the server gets each and acts on it, and the page never hears back, so
 * that only the page's own timeout ends the request. Returns a function that waits until the
 * server has answered the first of them. Undo it with page.unroute.
 */
export async function holdAnswers(
  page: Page,
  matches: (url: URL) => boolean,
  method: string,
): Promise<() => Promise<void>> {
  let answered!: () => void;
  const answeredOnce = new Promise<void>((resolve) => {
    answered = resolve;
  });
  await page.route(matches, async (route) => {
    if (route.request().method() !== method) return route.continue();
    // The server's answer, or its failure, ends the wait, so that a failure fails the test there.
    await route.fetch().finally(answered);
  });
  return () => answeredOnce;
}

/**
 * Fails the page's reads, its GET requests, of the addresses MATCHES picks, as a dropped
 * connection fails them. Undo it with page.unroute.
 */
export async function failListReads(page: Page, matches: (url: URL) => boolean): Promise<void> {
  await page.route(matches, (route) =>
    route.request().method() === 'GET' ? route.abort('failed') : route.continue(),
  );
}

/** The page reads again what it shows, as when the user comes back to its window. */
export async function comeBack(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
}

/**
 * The part of a list screen that holds SHOWN, its list of rows or the text that there are none:
 * marked busy, and dimmed, while the server is asked for the rows (apps/web/src/lists).
 */
export const rowsArea = (shown: Locator): Locator => shown.locator('..');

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
