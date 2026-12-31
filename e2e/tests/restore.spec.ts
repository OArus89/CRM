import type { APIRequestContext, Browser, BrowserContext } from '@playwright/test';
import { expect, NEW_PC, OWNER, setUp, test } from '../fixtures.ts';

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
});
