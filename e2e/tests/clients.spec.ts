import { ru } from '@motoservice/i18n';
import type { Page, Response, TestInfo } from '@playwright/test';
import { expect, test } from '../fixtures.ts';
import {
  answerTo,
  comeBack,
  failListReads,
  heading,
  holdAnswers,
  loseAnswers,
  rowsArea,
  scrollsSideways,
} from '../helpers.ts';

// The clients screens (docs/modules/clients.md, Web) on the shared server, which both widths use
// at once: every test names its clients apart, and finds them by that name.

/** N in base 26, written with the letters a to z. */
function letters(n: number): string {
  let text = '';
  let rest = n;
  do {
    text = String.fromCharCode(97 + (rest % 26)) + text;
    rest = Math.floor(rest / 26);
  } while (rest > 0);
  return text;
}

/**
 * A name no other test, or run, gives a client. Its tags are letters alone: the server looks for 3
 * digits or more of a query in phones too, and another test's phone must never match.
 */
function uniqueName(testInfo: TestInfo, label: string): string {
  const tag = `${testInfo.project.name} ${letters(Date.now())} ${letters(Math.floor(Math.random() * 26 ** 4))}`;
  return `E2E ${label} ${tag}`;
}

/** How many clients, active ones, have exactly this NAME. */
async function clientsNamed(page: Page, name: string): Promise<number> {
  const response = await page.request.get(`/api/v1/clients?query=${encodeURIComponent(name)}`);
  expect(response.status()).toBe(200);
  const { items } = (await response.json()) as { items: { name: string }[] };
  return items.filter((item) => item.name === name).length;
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

/** The client CLIENT_ID as the server has it. */
async function clientOf(
  page: Page,
  clientId: string,
): Promise<{ phone: string | null; address: string | null; version: number }> {
  const response = await page.request.get(`/api/v1/clients/${clientId}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as {
    phone: string | null;
    address: string | null;
    version: number;
  };
}

const form = ru.app.clients.form;

/** Saves the form that edits the client CLIENT_ID: the server's answer to the edit it sends. */
async function saveEdit(page: Page, clientId: string): Promise<Response> {
  const answered = answerTo(page, 'PATCH', `/api/v1/clients/${clientId}`);
  await page.getByRole('button', { name: form.save }).click();
  return answered;
}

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

  // Only the name is needed, and an email must be one: saving without the name, and with an
  // email that isn't one, says so, sends nothing, and takes the focus to the first of the two.
  await page.getByLabel(form.email).fill('not an email');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(ru.app.form.required)).toBeVisible();
  await expect(page.getByText(form.emailInvalid)).toBeVisible();
  await expect(page.getByLabel(form.name)).toBeFocused();

  await page.getByLabel(form.email).fill('');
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
  // Back has the focus, so that Enter pressed again opens no card.
  const back = dialog.getByRole('button', { name: ru.app.clients.duplicates.back });
  await expect(back).toBeFocused();
  await back.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel(form.name)).toHaveValue(relative);
  expect(await clientsNamed(page, relative)).toBe(0);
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

test('a save whose answer is lost keeps the input, says it may not have saved, and saves once', async ({
  page,
}, testInfo) => {
  const name = uniqueName(testInfo, 'Offline');
  await openNewClientForm(page);
  await page.getByLabel(form.name).fill(name);
  await page.getByLabel(form.notes).fill('Synthetic notes');

  // The server saves the client, and its answer is lost as a dropped connection loses it.
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const createClient = (url: URL) => url.pathname === '/api/v1/clients';
  await page.route(createClient, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch();
    await answered;
    return route.abort('failed');
  });
  await page.getByRole('button', { name: form.save }).click();

  // While it saves, what was sent can't change under it.
  await expect(page.getByRole('button', { name: form.saving })).toBeDisabled();
  await expect(page.getByLabel(form.name)).not.toBeEditable();
  answer();

  await expect(page.getByText(form.unreachable)).toBeVisible();
  await expect(heading(page, form.createHeading)).toBeVisible();
  await expect(page.getByLabel(form.name)).toHaveValue(name);
  await expect(page.getByLabel(form.notes)).toHaveValue('Synthetic notes');

  // With the connection back, the same input, sent again, is the client the first try made.
  await page.unroute(createClient);
  await page.getByRole('button', { name: form.save }).click();
  await expect(heading(page, name)).toBeVisible();
  expect(await clientsNamed(page, name)).toBe(1);
});

test('a save whose connection hangs gives up in time, keeps the input, and saves once', async ({
  page,
}, testInfo) => {
  const name = uniqueName(testInfo, 'Hung');
  const id = await addClient(page, { name });
  // The page's clock is a fake one, which the test moves on past the save's timeout.
  await page.clock.install();
  await page.goto(`/clients/${id}/edit`);
  await expect(page.getByLabel(form.name)).toHaveValue(name);
  await page.getByLabel(form.address).fill('Synthetic street 2');

  // The server saves the edit, and its answer never comes: the connection hangs.
  const card = (url: URL) => url.pathname === `/api/v1/clients/${id}`;
  const serverAnswered = await holdAnswers(page, card, 'PATCH');
  await page.getByRole('button', { name: form.save }).click();
  await serverAnswered();
  expect(await clientOf(page, id)).toMatchObject({ address: 'Synthetic street 2', version: 2 });
  await expect(page.getByRole('button', { name: form.saving })).toBeDisabled();
  await expect(page.getByRole('button', { name: form.cancel })).toBeDisabled();
  await expect(page.getByLabel(form.address)).not.toBeEditable();

  // Once the web client's timeout of 30 s has passed (REQUEST_TIMEOUT_MS in
  // apps/web/src/api/client.ts), the form gives up as on a lost connection: it can't tell whether
  // the edit was saved, and keeps it to send again.
  await page.clock.fastForward(30_000);
  await expect(page.getByText(form.unreachable)).toBeVisible();
  await expect(page.getByRole('button', { name: form.save })).toBeEnabled();
  await expect(page.getByRole('button', { name: form.cancel })).toBeEnabled();
  await expect(page.getByLabel(form.address)).toBeEditable();
  await expect(page.getByLabel(form.address)).toHaveValue('Synthetic street 2');
  await expect(heading(page, form.editHeading)).toBeVisible();

  // With the connection back, the same input, sent again, is the edit the first try saved: the
  // server refuses the version the form read, and the client as it is now holds the change.
  await page.unroute(card);
  const retried = await saveEdit(page, id);
  expect(retried.status()).toBe(409);
  expect(retried.request().postDataJSON()).toEqual({ version: 1, address: 'Synthetic street 2' });
  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByText('Synthetic street 2')).toBeVisible();
  expect(await clientOf(page, id)).toMatchObject({ address: 'Synthetic street 2', version: 2 });
});

test('the old phone typed back after a lost answer gets the conflict, and never says saved', async ({
  page,
}, testInfo) => {
  const name = uniqueName(testInfo, 'Typed back');
  const before = written(uniquePhone());
  const after = written(uniquePhone());
  const id = await addClient(page, { name, phone: before });
  await page.goto(`/clients/${id}/edit`);
  await expect(page.getByLabel(form.phone)).toHaveValue(before);

  // The server saves the new phone, and its answer is lost.
  await page.getByLabel(form.phone).fill(after);
  const card = (url: URL) => url.pathname === `/api/v1/clients/${id}`;
  const answer = await loseAnswers(page, card, 'PATCH');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByLabel(form.phone)).not.toBeEditable();
  answer();
  await expect(page.getByText(form.unreachable)).toBeVisible();
  await page.unroute(card);
  expect(await clientOf(page, id)).toMatchObject({ phone: after, version: 2 });

  // The old phone typed back is no change from the client the form read, but the server has moved
  // on: the save still asks it, with the version alone, and gets the conflict.
  await page.getByLabel(form.phone).fill(before);
  const refused = await saveEdit(page, id);
  expect(refused.status()).toBe(409);
  expect(refused.request().postDataJSON()).toEqual({ version: 1 });
  await expect(page.getByText(form.conflict)).toBeVisible();
  await expect(heading(page, form.editHeading)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(`/clients/${id}/edit`);

  // Read again, the form shows the phone the server has, and the old one can be saved anew.
  await page.getByRole('button', { name: form.reload }).click();
  await expect(page.getByLabel(form.phone)).toHaveValue(after);
  await expect(page.getByText(form.conflict)).toBeHidden();
  await page.getByLabel(form.phone).fill(before);
  await page.getByRole('button', { name: form.save }).click();
  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByRole('link', { name: before })).toBeVisible();
});

test('a save without changes still asks the server, and says saved only once it confirms', async ({
  page,
}, testInfo) => {
  const name = uniqueName(testInfo, 'Unchanged');
  const id = await addClient(page, { name });
  const edit = `/clients/${id}/edit`;

  // Nothing changed meanwhile: the server answers with the client as it is, and the card opens.
  await page.goto(edit);
  await expect(page.getByLabel(form.name)).toHaveValue(name);
  const confirmed = await saveEdit(page, id);
  expect(confirmed.status()).toBe(200);
  expect(confirmed.request().postDataJSON()).toEqual({ version: 1 });
  await expect(heading(page, name)).toBeVisible();

  // Its answer lost, and the client changed elsewhere meanwhile: sent again, the save meets that
  // change. It saved nothing of its own, so it never takes that change for its own.
  await page.goto(edit);
  await expect(page.getByLabel(form.name)).toHaveValue(name);
  const card = (url: URL) => url.pathname === `/api/v1/clients/${id}`;
  const answer = await loseAnswers(page, card, 'PATCH');
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByLabel(form.name)).not.toBeEditable();
  answer();
  await expect(page.getByText(form.unreachable)).toBeVisible();
  await page.unroute(card);
  const elsewhere = await page.request.patch(`/api/v1/clients/${id}`, {
    data: { version: 1, notes: 'Changed elsewhere' },
  });
  expect(elsewhere.status()).toBe(200);
  const refused = await saveEdit(page, id);
  expect(refused.status()).toBe(409);
  expect(refused.request().postDataJSON()).toEqual({ version: 1 });
  await expect(page.getByText(form.conflict)).toBeVisible();
  await expect(heading(page, form.editHeading)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(edit);
  await page.getByRole('button', { name: form.reload }).click();
  await expect(page.getByLabel(form.notes)).toHaveValue('Changed elsewhere');

  // Archived elsewhere while the form is open: the save is refused, and the form says why.
  const archived = await page.request.post(`/api/v1/clients/${id}/archive`, {
    data: { version: 2 },
  });
  expect(archived.status()).toBe(200);
  const refusedArchived = await saveEdit(page, id);
  expect(refusedArchived.status()).toBe(422);
  expect(await refusedArchived.json()).toMatchObject({ error: { code: 'CLIENT_ARCHIVED' } });
  expect(refusedArchived.request().postDataJSON()).toEqual({ version: 2 });
  await expect(page.getByText(form.archived)).toBeVisible();
  await expect(heading(page, form.editHeading)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(edit);
});

test('the list keeps its rows when reading them again fails, says so, and reads them again on request', async ({
  page,
}, testInfo) => {
  const name = uniqueName(testInfo, 'Read again');
  await addClient(page, { name });
  const [tag, suffix] = name.split(' ').slice(-2);
  await page.goto(`/clients?q=${encodeURIComponent(`${tag} ${suffix}`)}`);
  const list = page.getByRole('list', { name: ru.app.clients.listLabel });
  const row = list.getByRole('link', { name: new RegExp(name) });
  await expect(row).toBeVisible();

  // The list reads its rows again, as on coming back to the window, and the read fails.
  const listRead = (url: URL) => url.pathname === '/api/v1/clients';
  await failListReads(page, listRead);
  await comeBack(page);
  const notice = page.getByRole('group', { name: ru.app.clients.refreshFailed });
  await expect(notice.getByRole('alert')).toHaveText(ru.app.clients.refreshFailed);
  await expect(rowsArea(list)).toHaveAttribute('aria-busy', 'false');
  await expect(row).toBeVisible();

  // A retry from the keyboard reads them again, and takes the focus from the notice, which goes,
  // to the list.
  await page.unroute(listRead);
  const read = answerTo(page, 'GET', '/api/v1/clients');
  await notice.getByRole('button', { name: ru.app.clients.retry }).press('Enter');
  expect((await read).status()).toBe(200);
  await expect(notice).toBeHidden();
  await expect(list).toBeFocused();
  await expect(row).toBeVisible();
});

test('with the browser offline, the list says it couldn’t read its rows, and a save keeps the input', async ({
  page,
}, testInfo) => {
  const name = uniqueName(testInfo, 'Offline list');
  await addClient(page, { name });
  const [tag, suffix] = name.split(' ').slice(-2);
  await page.goto(`/clients?q=${encodeURIComponent(`${tag} ${suffix}`)}`);
  const list = page.getByRole('list', { name: ru.app.clients.listLabel });
  const row = list.getByRole('link', { name: new RegExp(name) });
  await expect(row).toBeVisible();

  // The browser says it has no network, and the list reads its rows again, as on coming back to
  // the window: it asks all the same, and says that it couldn't, rather than showing the rows as
  // they were read before as if they were current.
  await page.context().setOffline(true);
  await comeBack(page);
  const notice = page.getByRole('group', { name: ru.app.clients.refreshFailed });
  await expect(notice).toBeVisible();
  await expect(row).toBeVisible();

  // Once the network is back, the list reads its rows again by itself.
  await page.context().setOffline(false);
  await expect(notice).toBeHidden();
  await page.context().setOffline(true);

  // A save says that it can't tell whether it saved, rather than waiting for the network, and
  // keeps what was typed.
  const added = uniqueName(testInfo, 'Saved offline');
  await page.getByRole('link', { name: ru.app.clients.create }).click();
  await expect(heading(page, form.createHeading)).toBeVisible();
  await page.getByLabel(form.name).fill(added);
  await page.getByRole('button', { name: form.save }).click();
  await expect(page.getByText(form.unreachable)).toBeVisible();
  await expect(page.getByRole('button', { name: form.save })).toBeEnabled();
  await expect(page.getByLabel(form.name)).toHaveValue(added);

  // Back online, the same input, sent again, saves the client once.
  await page.context().setOffline(false);
  const saved = answerTo(page, 'POST', '/api/v1/clients');
  await page.getByRole('button', { name: form.save }).click();
  expect((await saved).status()).toBe(201);
  await expect(heading(page, added)).toBeVisible();
  expect(await clientsNamed(page, added)).toBe(1);
});
