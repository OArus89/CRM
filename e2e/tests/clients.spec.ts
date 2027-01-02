import { ru } from '@motoservice/i18n';
import type { Page, TestInfo } from '@playwright/test';
import { expect, test } from '../fixtures.ts';
import { heading, scrollsSideways } from '../helpers.ts';

// The clients screens (docs/modules/clients.md, Web) on the shared server, which both widths use
// at once: every test names its clients apart, and finds them by that name.

/** A name no other test, or run, gives a client. */
function uniqueName(testInfo: TestInfo, label: string): string {
  const tag = `${testInfo.project.name} ${Date.now().toString(36)} ${Math.random().toString(36).slice(2, 6)}`;
  return `E2E ${label} ${tag}`;
}

/** A Russian mobile number no other test, or run, gives a client: its ten digits after +7. */
function uniquePhone(): string {
  return `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
}

/** The phone's ten digits after +7 written as a person would: +7 926 123-45-67. */
function written(digits: string): string {
  return `+7 ${digits.slice(0, 3)} ${digits.slice(3, 6)}-${digits.slice(6, 8)}-${digits.slice(8)}`;
}

/** Adds a client through the API, as the signed-in owner: its id. */
async function addClient(page: Page, client: { name: string; phone?: string }): Promise<string> {
  const response = await page.request.post('/api/v1/clients', {
    headers: { 'idempotency-key': crypto.randomUUID() },
    data: { type: 'individual', ...client },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

const form = ru.app.clients.form;

async function openNewClientForm(page: Page) {
  await page.goto('/clients');
  await expect(heading(page, ru.app.clients.heading)).toBeVisible();
  await page.getByRole('link', { name: ru.app.clients.create }).click();
  await expect(heading(page, form.createHeading)).toBeVisible();
}

test('a client is created with a name and a phone, and found by either', async ({
  page,
}, testInfo) => {
  const name = uniqueName(testInfo, 'Created');
  const phone = uniquePhone();
  await openNewClientForm(page);
  expect(await scrollsSideways(page)).toBe(false);

  // Only the name is needed: saving without it says so, and sends nothing.
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(ru.app.form.required)).toBeVisible();

  await page.getByLabel(form.name).fill(name);
  await page.getByLabel(form.phone).fill(written(phone));
  await page.getByRole('button', { name: form.save }).click();

  // The card, once the server has saved it, with the phone to call.
  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByRole('link', { name: written(phone) })).toHaveAttribute(
    'href',
    `tel:+7${phone}`,
  );
  await expect(page.getByText(ru.app.clients.types.individual)).toBeVisible();

  await page.getByRole('link', { name: ru.app.clients.card.back }).click();
  const search = page.getByRole('searchbox', { name: ru.app.clients.search });
  const list = page.getByRole('list', { name: ru.app.clients.listLabel });
  // The rows found so far stay while a search runs: wait for the server's answer to this one.
  const found = async (query: string) => {
    const answered = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === '/api/v1/clients' && url.searchParams.get('query') === query;
    });
    await search.fill(query);
    await answered;
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list.getByRole('link', { name: new RegExp(name) })).toBeVisible();
  };
  // By the last words of the name, in another case and order.
  const [tag, suffix] = name.split(' ').slice(-2);
  await found(`${suffix} ${tag}`.toUpperCase());
  // By the phone, written with 8 and without its last digits.
  await found(`8 ${phone.slice(0, 3)} ${phone.slice(3, 7)}`);
  expect(await scrollsSideways(page)).toBe(false);

  // The search stays in the address, for Back from a client's card.
  await list.getByRole('link', { name: new RegExp(name) }).click();
  await expect(heading(page, name)).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue(`8 ${phone.slice(0, 3)} ${phone.slice(3, 7)}`);
});

test('a client with a phone already known is a possible duplicate, saved only if chosen', async ({
  page,
}, testInfo) => {
  const known = uniqueName(testInfo, 'Known');
  const phone = uniquePhone();
  await addClient(page, { name: known, phone: written(phone) });

  const relative = uniqueName(testInfo, 'Relative');
  await openNewClientForm(page);
  await page.getByLabel(form.name).fill(relative);
  // The same number, written as many people write it.
  await page.getByLabel(form.phone).fill(`8 (${phone.slice(0, 3)}) ${phone.slice(3)}`);
  await page.getByRole('button', { name: form.save }).click();

  const dialog = page.getByRole('dialog', { name: ru.app.clients.duplicates.heading });
  await expect(dialog).toContainText(known);
  await expect(dialog).toContainText(written(phone));
  expect(await scrollsSideways(page)).toBe(false);

  // Back to the form, nothing saved and nothing lost; then saved, as a family shares a phone.
  await dialog.getByRole('button', { name: ru.app.clients.duplicates.back }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel(form.name)).toHaveValue(relative);
  await page.getByRole('button', { name: form.save }).click();
  await dialog.getByRole('button', { name: ru.app.clients.duplicates.saveAnyway }).click();
  await expect(heading(page, relative)).toBeVisible();
});

test('an archived client leaves the list and search, and comes back when restored', async ({
  page,
}, testInfo) => {
  const name = uniqueName(testInfo, 'Archived');
  const id = await addClient(page, { name });
  await page.goto(`/clients/${id}`);
  await expect(heading(page, name)).toBeVisible();

  await page.getByRole('button', { name: ru.app.clients.card.archive }).click();
  const confirm = page.getByRole('dialog', { name: ru.app.clients.archiveDialog.heading });
  await expect(confirm).toContainText(ru.app.clients.archiveDialog.body);
  await confirm.getByRole('button', { name: ru.app.clients.archiveDialog.confirm }).click();

  // Archived, the card offers only restoring it.
  await expect(page.getByText(ru.app.clients.card.archived)).toBeVisible();
  await expect(page.getByRole('link', { name: ru.app.clients.card.edit })).toHaveCount(0);
  const restore = page.getByRole('button', { name: ru.app.clients.card.restore });
  await expect(restore).toBeVisible();

  // Search leaves it out; the archive has it.
  await page.getByRole('link', { name: ru.app.clients.card.back }).click();
  const search = page.getByRole('searchbox', { name: ru.app.clients.search });
  await search.fill(name);
  await expect(page.getByText(ru.app.clients.notFound)).toBeVisible();
  await page.getByLabel(ru.app.clients.archive, { exact: true }).check();
  const list = page.getByRole('list', { name: ru.app.clients.listLabel });
  await list.getByRole('link', { name: new RegExp(name) }).click();

  await restore.click();
  await expect(page.getByText(ru.app.clients.card.archived)).toBeHidden();
  await expect(page.getByRole('link', { name: ru.app.clients.card.edit })).toBeVisible();
});

test('an edit is saved, and the card shows it', async ({ page }, testInfo) => {
  const name = uniqueName(testInfo, 'Edited');
  const id = await addClient(page, { name });
  await page.goto(`/clients/${id}`);
  await page.getByRole('link', { name: ru.app.clients.card.edit }).click();
  await expect(heading(page, form.editHeading)).toBeVisible();
  await expect(page.getByLabel(form.name)).toHaveValue(name);

  await page.getByLabel(form.address).fill('Synthetic street 1');
  await page.getByRole('button', { name: form.save }).click();

  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByText('Synthetic street 1')).toBeVisible();
});

test('a save that never reaches the server keeps the input and says nothing was saved', async ({
  page,
}, testInfo) => {
  const name = uniqueName(testInfo, 'Offline');
  await openNewClientForm(page);
  await page.getByLabel(form.name).fill(name);
  await page.getByLabel(form.notes).fill('Synthetic notes');

  // The create fails as a dropped connection does; the duplicate check still answers.
  const createClient = (url: URL) => url.pathname === '/api/v1/clients';
  await page.route(createClient, (route) =>
    route.request().method() === 'POST' ? route.abort('failed') : route.continue(),
  );
  await page.getByRole('button', { name: form.save }).click();

  await expect(page.getByText(form.unreachable)).toBeVisible();
  await expect(heading(page, form.createHeading)).toBeVisible();
  await expect(page.getByLabel(form.name)).toHaveValue(name);
  await expect(page.getByLabel(form.notes)).toHaveValue('Synthetic notes');

  // With the connection back, the same input saves, once.
  await page.unroute(createClient);
  await page.getByRole('button', { name: form.save }).click();
  await expect(heading(page, name)).toBeVisible();
  const found = await page.request.get(`/api/v1/clients?query=${encodeURIComponent(name)}`);
  expect(((await found.json()) as { items: unknown[] }).items).toHaveLength(1);
});
