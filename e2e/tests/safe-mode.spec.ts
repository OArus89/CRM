// Restoring with the setup code (architecture §15): on a server that found its database damaged,
// which starts in safe mode, and in place of the setup, on a server that replaces another.
import { fill, formatDateTime, formatFileSize, ru } from '@motoservice/i18n';
import type { Page, Route } from '@playwright/test';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  truncate,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, NEW_PC, OWNER, setUp, test, TIME_ZONE } from '../fixtures.ts';
import { heading, scrollsSideways } from '../helpers.ts';

const text = ru.app.setup.restore;
const DAMAGED = 'not a database any more';

// A restore replaces the server's data and restarts it: each test has a server of its own. The
// page shows times on the PC's clock, as the server has no workshop to give its own.
test.use({ storageState: NEW_PC, signedIn: false, timezoneId: TIME_ZONE });

/** A backup made now by the PC of PAGE, which has set up the server at BASE_URL. */
async function backupOn(page: Page, baseURL: string) {
  const made = await page.request.post(`${baseURL}/api/v1/backups`);
  expect(made.status()).toBe(200);
  return (await made.json()) as { name: string; createdAt: number; size: number };
}

/** How the page lists BACKUP, and when it says the backup was made. */
function shown(backup: { createdAt: number; size: number }) {
  const dateTime = formatDateTime(backup.createdAt, TIME_ZONE);
  return {
    dateTime,
    option: fill(text.backupOption, { dateTime, size: formatFileSize(backup.size) }),
  };
}

/** Asks, on the restore page, for the backup listed as OPTION, with CODE, for a PC named NAME. */
async function restoreWith(page: Page, option: string, code: string, name: string) {
  await page.getByLabel(text.backup).selectOption({ label: option });
  await page.getByLabel(ru.app.setup.code.label).fill(code);
  await page.getByLabel(ru.app.setup.workshop.device).fill(name);
  await page.getByRole('button', { name: text.submit }).click();
}

/** The backup NAME, downloaded by the PC of PAGE into a folder of its own, as an owner keeps one. */
async function downloaded(page: Page, baseURL: string, name: string): Promise<string> {
  const response = await page.request.get(`${baseURL}/api/v1/backups/${name}/download`);
  expect(response.status()).toBe(200);
  const file = path.join(await mkdtemp(path.join(os.tmpdir(), 'motoservice-e2e-pc-')), name);
  await writeFile(file, await response.body());
  return file;
}

/** Asks, on the restore page, for the backup in FILE on the PC, with CODE, for a PC named NAME. */
async function restoreFromFile(page: Page, file: string, code: string, name: string) {
  await page.getByLabel(text.file).setInputFiles(file);
  await page.getByLabel(ru.app.setup.code.label).fill(code);
  await page.getByLabel(ru.app.setup.workshop.device).fill(name);
  await page.getByRole('button', { name: text.submit }).click();
}

/** Once the page opens again with the backup's data, signs in as its owner. */
async function signInAsOwner(page: Page) {
  await expect(heading(page, ru.app.auth.signIn.heading)).toBeVisible({ timeout: 90_000 });
  await page.getByLabel(ru.app.auth.signIn.login).fill(OWNER.login);
  await page.getByLabel(ru.app.auth.signIn.password).fill(OWNER.password);
  await page.getByRole('button', { name: ru.app.auth.signIn.submit }).click();
  await expect(heading(page, ru.app.sections.home)).toBeVisible();
}

/** The names of the devices the restored data pairs, as the owner of PAGE lists them. */
async function deviceNames(page: Page, baseURL: string): Promise<string[]> {
  const response = await page.request.get(`${baseURL}/api/v1/devices`);
  expect(response.status()).toBe(200);
  const { devices } = (await response.json()) as { devices: { name: string }[] };
  return devices.map((device) => device.name).sort();
}

test('a server whose database is damaged starts in safe mode, and a backup brings its data back', async ({
  page,
  browser,
  freshServer,
}) => {
  test.setTimeout(180_000);
  const base = freshServer.baseURL;
  await setUp(page, freshServer);
  const backup = await backupOn(page, base);
  const { dateTime, option } = shown(backup);

  // The database, overwritten as a failing disk might leave it.
  const code = await freshServer.restart(async () => {
    const file = path.join(freshServer.dataDir, 'motoservice.db');
    await writeFile(file, DAMAGED);
    await rm(`${file}-wal`, { force: true });
    await rm(`${file}-shm`, { force: true });
  });

  // The PC, paired and signed in before, finds the server in safe mode.
  await page.goto(base);
  await expect(heading(page, text.safeModeHeading)).toBeVisible();
  await expect(page.getByText(text.safeModeIntro)).toBeVisible();
  expect(await scrollsSideways(page)).toBe(false);
  // So does any other, such as one the data never paired.
  const other = await browser.newContext({ storageState: NEW_PC, ignoreHTTPSErrors: true });
  const otherPage = await other.newPage();
  await otherPage.goto(base);
  await expect(heading(otherPage, text.safeModeHeading)).toBeVisible();
  // The API says why, rather than answer from the empty database in place of the damaged one:
  // a phone would read DEVICE_NOT_PAIRED as its pairing revoked.
  const session = await page.request.get(`${base}/api/v1/auth/session`);
  expect([
    session.status(),
    ((await session.json()) as { error: { code: string } }).error.code,
  ]).toEqual([503, 'SAFE_MODE']);

  // The code the setup spent is gone: safe mode made a new one.
  await restoreWith(page, option, '0000-0000-0000', 'Office PC');
  await expect(page.getByText(ru.app.setup.code.wrong)).toBeVisible();
  await restoreWith(page, option, code, 'Office PC');
  await expect(page.getByRole('status')).toHaveText(
    fill(ru.app.backups.restore.restarting, { dateTime }),
  );

  await signInAsOwner(page);
  // The page left open on the other PC opens again once the server is back, at signing in, which
  // pairs that PC with the restored data.
  await expect(heading(otherPage, ru.app.auth.signIn.heading)).toBeVisible({ timeout: 30_000 });
  await other.close();
  // The PC that restored is a device of the restored data; the one the setup paired still is.
  expect(await deviceNames(page, base)).toEqual(['Front desk', 'Office PC']);
  // The damaged database stays beside the backups.
  const backupsDir = path.join(freshServer.dataDir, 'backups');
  const replaced = (await readdir(backupsDir)).filter((name) => name.startsWith('replaced-'));
  expect(replaced).toHaveLength(1);
  expect(await readFile(path.join(backupsDir, replaced[0] ?? '', 'motoservice.db'), 'utf8')).toBe(
    DAMAGED,
  );
});

test('a server that replaces another restores its backup in place of the setup', async ({
  page,
  freshServer,
}) => {
  test.setTimeout(180_000);
  const base = freshServer.baseURL;
  await setUp(page, freshServer);
  const backup = await backupOn(page, base);
  const { dateTime, option } = shown(backup);

  // A new machine, with the old one's backup copied into its empty data folder.
  const code = await freshServer.restart(async () => {
    const { dataDir } = freshServer;
    const aside = await mkdtemp(path.join(os.tmpdir(), 'motoservice-e2e-backup-'));
    await rename(path.join(dataDir, 'backups', backup.name), path.join(aside, backup.name));
    for (const entry of await readdir(dataDir)) {
      await rm(path.join(dataDir, entry), { recursive: true, force: true, maxRetries: 5 });
    }
    await mkdir(path.join(dataDir, 'backups'));
    await rename(path.join(aside, backup.name), path.join(dataDir, 'backups', backup.name));
    await rm(aside, { recursive: true, force: true });
  });

  await page.goto(base);
  await expect(heading(page, ru.app.setup.heading)).toBeVisible();
  await page.getByRole('button', { name: text.start }).click();
  await expect(heading(page, text.heading)).toBeVisible();
  // Back to the setup, and the setup's first step offers the restore again.
  await page.getByRole('button', { name: text.back }).click();
  await expect(heading(page, ru.app.setup.heading)).toBeVisible();
  await page.getByRole('button', { name: text.start }).click();
  await expect(page.getByLabel(text.backup)).toHaveValue(backup.name);
  expect(await scrollsSideways(page)).toBe(false);

  await restoreWith(page, option, code, 'New front desk');
  await expect(page.getByRole('status')).toHaveText(
    fill(ru.app.backups.restore.restarting, { dateTime }),
  );

  await signInAsOwner(page);
  expect(await deviceNames(page, base)).toEqual(['Front desk', 'New front desk']);
});

test('the setup wizard says that the latest restore failed, as such a restore brings the PC back to it', async ({
  page,
  freshServer,
}) => {
  const failedAt = Date.UTC(2026, 11, 30, 9);
  const backupCreatedAt = Date.UTC(2026, 11, 29, 3);
  await page.route('**/api/v1/setup/backups', (route) =>
    route.fulfill({
      json: {
        backups: [],
        lastRestore: {
          at: failedAt,
          backupName: 'motoservice-2026-12-29T03-00-00.000Z.tar.gz',
          backupCreatedAt,
          outcome: 'failed',
          reason: 'failed',
        },
      },
    }),
  );

  await page.goto(freshServer.baseURL);

  await expect(heading(page, ru.app.setup.heading)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText(
    fill(text.lastFailed, {
      backup: formatDateTime(backupCreatedAt, TIME_ZONE),
      dateTime: formatDateTime(failedAt, TIME_ZONE),
    }),
  );
});

test('the restore page offers a file from the PC when the server keeps no backup', async ({
  page,
  freshServer,
}) => {
  await page.goto(freshServer.baseURL);
  await page.getByRole('button', { name: text.start }).click();

  await expect(page.getByText(text.none)).toBeVisible();
  await expect(page.getByLabel(text.file)).toBeVisible();
  await expect(page.getByLabel(text.backup)).toHaveCount(0);
  await expect(page.getByText(text.source)).toHaveCount(0);
  // Copying the file onto the server does as well.
  await expect(page.getByText(text.copyInstead)).toBeVisible();
  await expect(page.getByRole('button', { name: text.refresh })).toBeVisible();
  expect(await scrollsSideways(page)).toBe(false);

  // Copied there, the backup is what the page then offers.
  const copied = 'motoservice-2026-12-30T03-00-00.000Z.tar.gz';
  await mkdir(path.join(freshServer.dataDir, 'backups'), { recursive: true });
  await writeFile(path.join(freshServer.dataDir, 'backups', copied), 'a copy');
  await page.getByRole('button', { name: text.refresh }).click();
  await expect(page.getByLabel(text.fromServer)).toBeChecked();
  await expect(page.getByLabel(text.backup)).toBeVisible();
  await expect(page.getByLabel(text.file)).toHaveCount(0);
});

test('a file chosen while the server keeps no backup stays chosen once one turns up there', async ({
  page,
  freshServer,
}) => {
  const file = path.join(
    await mkdtemp(path.join(os.tmpdir(), 'motoservice-e2e-pc-')),
    'motoservice-2026-12-29T03-00-00.000Z.tar.gz',
  );
  await writeFile(file, 'a download');
  await page.goto(freshServer.baseURL);
  await page.getByRole('button', { name: text.start }).click();
  await page.getByLabel(text.file).setInputFiles(file);

  // Another PC sends one meanwhile.
  await mkdir(path.join(freshServer.dataDir, 'backups'), { recursive: true });
  await writeFile(
    path.join(freshServer.dataDir, 'backups', 'motoservice-2026-12-30T03-00-00.000Z.tar.gz'),
    'a copy',
  );
  await page.getByRole('button', { name: text.refresh }).click();

  await expect(page.getByLabel(text.fromFile)).toBeChecked();
  expect(
    await page.getByLabel(text.file).evaluate((input: HTMLInputElement) => input.files?.length),
  ).toBe(1);
  // Chosen again, the file field starts empty, and so does what the page would send.
  await page.getByLabel(text.fromServer).check();
  await page.getByLabel(text.fromFile).check();
  await page.getByLabel(ru.app.setup.code.label).fill(freshServer.code);
  await page.getByLabel(ru.app.setup.workshop.device).fill('Office PC');
  await page.getByRole('button', { name: text.submit }).click();
  await expect(page.getByText(text.fileRequired)).toBeVisible();
  await rm(path.dirname(file), { recursive: true, force: true, maxRetries: 5 });
});

test('the page keeps the way back to the setup closed while it sends a file', async ({
  page,
  freshServer,
}) => {
  const file = path.join(
    await mkdtemp(path.join(os.tmpdir(), 'motoservice-e2e-pc-')),
    'motoservice-2026-12-30T03-00-00.000Z.tar.gz',
  );
  await writeFile(file, Buffer.alloc(64 * 1024, 7));
  // Held, as a large file takes minutes to send.
  let held: Route | undefined;
  await page.route('**/api/v1/setup/backups', async (route) => {
    if (route.request().method() === 'POST') held = route;
    else await route.fallback();
  });
  await page.goto(freshServer.baseURL);
  await page.getByRole('button', { name: text.start }).click();

  await restoreFromFile(page, file, freshServer.code, 'Office PC');

  await expect(page.getByRole('progressbar')).toBeVisible();
  await expect(page.getByRole('button', { name: text.back })).toBeDisabled();
  // Once the upload fails, the way back opens again.
  await expect.poll(() => held).toBeDefined();
  await held?.abort();
  await expect(page.getByRole('alert')).toHaveText(text.fileUnreachable);
  await expect(page.getByRole('button', { name: text.back })).toBeEnabled();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await rm(path.dirname(file), { recursive: true, force: true, maxRetries: 5 });
});

test('a server that replaces another restores a backup file uploaded from the PC', async ({
  page,
  freshServer,
}) => {
  test.setTimeout(180_000);
  const base = freshServer.baseURL;
  await setUp(page, freshServer);
  const backup = await backupOn(page, base);
  const { dateTime } = shown(backup);
  const kept = await downloaded(page, base, backup.name);

  // A new machine, whose data folder is empty: the backup is on the PC alone.
  const code = await freshServer.restart(async () => {
    for (const entry of await readdir(freshServer.dataDir)) {
      await rm(path.join(freshServer.dataDir, entry), {
        recursive: true,
        force: true,
        maxRetries: 5,
      });
    }
  });

  await page.goto(base);
  await page.getByRole('button', { name: text.start }).click();
  await restoreFromFile(page, kept, code, 'New front desk');
  await expect(page.getByRole('status')).toHaveText(
    fill(ru.app.backups.restore.restarting, { dateTime }),
  );

  await signInAsOwner(page);
  expect(await deviceNames(page, base)).toEqual(['Front desk', 'New front desk']);
  // The server keeps the backup it took in, under its own name, as it listed it.
  expect(await readdir(path.join(freshServer.dataDir, 'backups'))).toContain(backup.name);
  await rm(path.dirname(kept), { recursive: true, force: true });
});

test('in safe mode, the copy the owner kept on the PC replaces the damaged one on the server, and brings the data back', async ({
  page,
  freshServer,
}) => {
  test.setTimeout(180_000);
  const base = freshServer.baseURL;
  await setUp(page, freshServer);
  const backup = await backupOn(page, base);
  const { dateTime } = shown(backup);
  const kept = await downloaded(page, base, backup.name);
  // A failing disk, which damaged the database and cut short the backup beside it.
  const cutShort = { ...backup, size: backup.size - 1000 };
  const code = await freshServer.restart(async () => {
    const file = path.join(freshServer.dataDir, 'motoservice.db');
    await writeFile(file, DAMAGED);
    await rm(`${file}-wal`, { force: true });
    await rm(`${file}-shm`, { force: true });
    await truncate(path.join(freshServer.dataDir, 'backups', backup.name), cutShort.size);
  });

  await page.goto(base);
  await expect(heading(page, text.safeModeHeading)).toBeVisible();
  // The damaged copy on the server fails its check.
  await restoreWith(page, shown(cutShort).option, code, 'Office PC');
  await expect(page.getByRole('alert')).toHaveText(ru.app.backups.restore.damaged);
  await page.getByLabel(text.fromFile).check();
  await restoreFromFile(page, kept, code, 'Office PC');
  await expect(page.getByRole('status')).toHaveText(
    fill(ru.app.backups.restore.restarting, { dateTime }),
  );

  await signInAsOwner(page);
  expect(await deviceNames(page, base)).toEqual(['Front desk', 'Office PC']);
  await rm(path.dirname(kept), { recursive: true, force: true });
});

test('a file goes to the server only with the right code, and one that is no backup is refused', async ({
  page,
  freshServer,
}) => {
  // Larger than the server reads before it answers a wrong code, which the browser still gets.
  const junk = path.join(
    await mkdtemp(path.join(os.tmpdir(), 'motoservice-e2e-pc-')),
    'motoservice-2026-12-30T03-00-00.000Z.tar.gz',
  );
  await writeFile(junk, Buffer.alloc(8 * 1024 * 1024, 7));
  await page.goto(freshServer.baseURL);
  await page.getByRole('button', { name: text.start }).click();

  await restoreFromFile(page, junk, '0000-0000-0000', 'Office PC');
  await expect(page.getByText(ru.app.setup.code.wrong)).toBeVisible();
  await expect(page.getByLabel(ru.app.setup.code.label)).toBeFocused();
  await page.getByLabel(ru.app.setup.code.label).fill(freshServer.code);
  await page.getByRole('button', { name: text.submit }).click();
  await expect(page.getByRole('alert')).toHaveText(text.fileDamaged);
  // Nothing of it stays on the server.
  expect(
    (await readdir(path.join(freshServer.dataDir, 'backups'))).filter((name) =>
      name.startsWith('motoservice-'),
    ),
  ).toEqual([]);
  await rm(path.dirname(junk), { recursive: true, force: true });
});
