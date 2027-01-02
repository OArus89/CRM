// The print details of docs/modules/work-orders.md (decision 9, WO-012) through the routes:
// acceptance criterion 46, and criterion 34 for the print details. The form is the web client's.
import { errorResponse, session, workshopSettings } from '@motoservice/contracts';
import { ormOf, schema } from '@motoservice/db';
import {
  PERMISSIONS,
  PRESETS,
  PRINT_DETAILS_MAX_LENGTH,
  PRINT_DETAILS_MAX_LINES,
  type PermissionCode,
} from '@motoservice/domain';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addWorkshop, buildTestApi, signedInAs, TEST_NOW, type TestApi } from '../../testing.ts';

// Cyrillic text, escaped: code holds no Cyrillic (CLAUDE.md, Language rules).
/** "Main street 1", as a Russian address starts: "ul. Primernaya, 1". */
const ADDRESS = '\u0443\u043b. \u041f\u0440\u0438\u043c\u0435\u0440\u043d\u0430\u044f, 1';
/** "TIN", the Russian taxpayer number, with a synthetic one. */
const TAX_NUMBER = '\u0418\u041d\u041d 7700000000';
/** Print details of three lines, as the owner types them. */
const DETAILS = `${ADDRESS}\n+7 900 000-00-00\n${TAX_NUMBER}`;

let api: TestApi;
/** The owner, who alone holds workshop.edit among the presets (decision 9). */
let owner: Record<string, string>;

beforeEach(async () => {
  api = await buildTestApi();
  owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });
});

afterEach(async () => {
  await api.app.close();
});

function code(response: { json: () => unknown }): string {
  return errorResponse.parse(response.json()).error.code;
}

function read(headers = owner) {
  return api.app.inject({ method: 'GET', url: '/api/v1/workshop', headers });
}

function save(payload: object, headers = owner) {
  return api.app.inject({ method: 'PATCH', url: '/api/v1/workshop', headers, payload });
}

/** The workshop's settings, as GET answers them. */
async function settings() {
  const response = await read();
  expect(response.statusCode, response.body).toBe(200);
  return workshopSettings.parse(response.json());
}

/** Saves PAYLOAD, which must go through: the settings it answers. */
async function saved(payload: object) {
  const response = await save(payload);
  expect(response.statusCode, response.body).toBe(200);
  return workshopSettings.parse(response.json());
}

/** The print details in the session of the caller HEADERS. */
async function sessionDetails(headers = owner): Promise<string | null | undefined> {
  const response = await api.app.inject({ method: 'GET', url: '/api/v1/auth/session', headers });
  expect(response.statusCode).toBe(200);
  return session.parse(response.json()).workshop?.printDetails;
}

/** The workshop WORKSHOP_ID's row, as stored. */
function stored(workshopId = api.workshopId) {
  const row = ormOf(api.db)
    .select()
    .from(schema.workshops)
    .where(eq(schema.workshops.id, workshopId))
    .get();
  if (row === undefined) throw new Error(`No workshop ${workshopId}`);
  return row;
}

/** The audit log's entries about workshops, oldest first, with their changes read. */
function workshopAudit() {
  return ormOf(api.db)
    .select()
    .from(schema.auditLog)
    .where(eq(schema.auditLog.entityType, 'workshop'))
    .orderBy(schema.auditLog.at, schema.auditLog.id)
    .all()
    .map((entry) => ({
      ...entry,
      changes: entry.changes === null ? null : (JSON.parse(entry.changes) as unknown),
    }));
}

/** The user with LOGIN, and the device they signed in on. */
function whoIs(login: string): { readonly userId: string; readonly deviceId: string } {
  const row = api.db
    .prepare<[string], { userId: string; deviceId: string }>(
      'SELECT users.id AS userId, sessions.device_id AS deviceId FROM users JOIN sessions ON sessions.user_id = users.id WHERE users.login = ?',
    )
    .get(login);
  if (row === undefined) throw new Error(`No user ${login} signed in`);
  return row;
}

/** N lines of text, each named by its number. */
function lines(n: number): string[] {
  return Array.from({ length: n }, (_, index) => `Line ${index + 1}`);
}

describe('reading the settings', () => {
  it("answers the workshop's name, its print details, none at first, and its version", async () => {
    expect(await settings()).toEqual({ name: 'Test workshop', printDetails: null, version: 1 });
  });

  it("answers only the caller's own workshop (spec §15 case 2)", async () => {
    const other = addWorkshop(api.db, 'Other workshop');
    ormOf(api.db)
      .update(schema.workshops)
      .set({ printDetails: 'Other street 2', version: 7 })
      .where(eq(schema.workshops.id, other))
      .run();

    expect(await settings()).toEqual({ name: 'Test workshop', printDetails: null, version: 1 });
  });
});

describe('saving the print details (criterion 46)', () => {
  it('keeps them, gives the session them at once, and audits the change without the text', async () => {
    api.clock.now = TEST_NOW + 60_000;

    const answer = await saved({ version: 1, printDetails: DETAILS });

    expect(answer).toEqual({ name: 'Test workshop', printDetails: DETAILS, version: 2 });
    expect(await settings()).toEqual(answer);
    expect(stored()).toMatchObject({
      printDetails: DETAILS,
      version: 2,
      updatedAt: TEST_NOW + 60_000,
    });
    expect(await sessionDetails()).toBe(DETAILS);
    const { userId, deviceId } = whoIs('owner');
    const entries = workshopAudit();
    expect(entries).toEqual([
      {
        id: expect.any(String) as string,
        workshopId: api.workshopId,
        at: TEST_NOW + 60_000,
        actorId: userId,
        deviceId,
        action: 'workshop.updated',
        entityType: 'workshop',
        entityId: api.workshopId,
        changes: { printDetails: [null, null] },
      },
    ]);
    // By name only: no part of the text is copied anywhere into the log (CLAUDE.md, Audit).
    const logged = JSON.stringify(ormOf(api.db).select().from(schema.auditLog).all());
    for (const part of [ADDRESS, TAX_NUMBER, '7700000000', '+7 900']) {
      expect(logged).not.toContain(part);
    }
  });

  it('keeps the text as typed, each line break as \\n, without the blank lines and spaces around it', async () => {
    const typed = `\n\n  ${ADDRESS}\r\n\r\n   Phone\rTax number  \t\r\n\n`;

    const answer = await saved({ version: 1, printDetails: typed });

    expect(answer.printDetails).toBe(`${ADDRESS}\n\n   Phone\nTax number`);
    expect(stored().printDetails).toBe(`${ADDRESS}\n\n   Phone\nTax number`);
  });

  it('counts a line break as one character, however it is written', async () => {
    const tenLines = lines(PRINT_DETAILS_MAX_LINES).join('\n');
    // 1,000 characters on 10 lines, the last one filled out.
    const most = `${tenLines}${'x'.repeat(PRINT_DETAILS_MAX_LENGTH - tenLines.length)}`;
    const sent = most.replaceAll('\n', '\r\n');
    expect(sent.length).toBe(PRINT_DETAILS_MAX_LENGTH + PRINT_DETAILS_MAX_LINES - 1);

    const answer = await saved({ version: 1, printDetails: sent });

    expect(answer.printDetails).toBe(most);
    expect(stored().printDetails).toBe(most);
  });

  it('takes 1,000 characters on 10 lines, with blank lines around them, which count for nothing', async () => {
    const most = 'x'.repeat(PRINT_DETAILS_MAX_LENGTH);
    const tenLines = lines(PRINT_DETAILS_MAX_LINES).join('\n');

    expect((await saved({ version: 1, printDetails: most })).printDetails).toBe(most);
    expect((await saved({ version: 2, printDetails: ` ${most} \n` })).version).toBe(2);
    expect((await saved({ version: 2, printDetails: `\n\n${tenLines}\n\n` })).printDetails).toBe(
      tenLines,
    );
  });

  it('clears them with null, an empty string or a blank text, and audits each clear', async () => {
    for (const cleared of [null, '', ' \n\t\n ']) {
      const { version } = await settings();
      await saved({ version, printDetails: DETAILS });

      const answer = await saved({ version: version + 1, printDetails: cleared });

      expect(answer).toEqual({ name: 'Test workshop', printDetails: null, version: version + 2 });
      expect(await sessionDetails()).toBeNull();
    }
    expect(workshopAudit().map((entry) => [entry.action, entry.changes])).toEqual(
      Array.from({ length: 6 }, () => ['workshop.updated', { printDetails: [null, null] }]),
    );
  });

  it('answers a save that changes nothing as it is, with no new version and no audit entry', async () => {
    await saved({ version: 1, printDetails: DETAILS });

    for (const payload of [
      { version: 2, printDetails: DETAILS },
      // The same text once the blank lines and spaces around it are gone.
      { version: 2, printDetails: `\n ${DETAILS} \n` },
      // The same text with its line breaks written otherwise.
      { version: 2, printDetails: DETAILS.replaceAll('\n', '\r\n') },
      { version: 2, printDetails: DETAILS.replaceAll('\n', '\r') },
      // Leaving them out keeps them.
      { version: 2 },
    ]) {
      expect(await saved(payload)).toEqual({
        name: 'Test workshop',
        printDetails: DETAILS,
        version: 2,
      });
    }
    await saved({ version: 2, printDetails: null });
    expect(await saved({ version: 3, printDetails: '  ' })).toMatchObject({ version: 3 });
    expect(await saved({ version: 3, printDetails: null })).toMatchObject({ version: 3 });
    expect(workshopAudit()).toHaveLength(2);
    expect(stored().version).toBe(3);
  });

  it("changes only the caller's own workshop (spec §15 case 2)", async () => {
    const other = addWorkshop(api.db, 'Other workshop');

    await saved({ version: 1, printDetails: DETAILS });

    expect(stored(other)).toMatchObject({ printDetails: null, version: 1 });
  });
});

describe('concurrent saves', () => {
  it('refuse a save of an older version with CONFLICT, and change nothing', async () => {
    await saved({ version: 1, printDetails: DETAILS });

    const response = await save({ version: 1, printDetails: 'Someone else street 3' });

    expect(response.statusCode).toBe(409);
    expect(code(response)).toBe('CONFLICT');
    expect(await settings()).toEqual({ name: 'Test workshop', printDetails: DETAILS, version: 2 });
    expect(workshopAudit()).toHaveLength(1);
  });

  it("refuse a save that changes nothing too, when its version is not the workshop's", async () => {
    await saved({ version: 1, printDetails: DETAILS });

    for (const payload of [
      { version: 1, printDetails: DETAILS },
      { version: 1 },
      { version: 3 },
      { version: 1, printDetails: null },
    ]) {
      const response = await save(payload);

      expect(response.statusCode, JSON.stringify(payload)).toBe(409);
      expect(code(response)).toBe('CONFLICT');
    }
    expect(stored()).toMatchObject({ printDetails: DETAILS, version: 2 });
    expect(workshopAudit()).toHaveLength(1);
  });

  it('let one of two saves from one version through, and refuse the other', async () => {
    const { version } = await settings();
    const another = await signedInAs(api, { login: 'owner2', presets: ['owner'] });

    const [first, second] = await Promise.all([
      save({ version, printDetails: 'First street 1' }),
      save({ version, printDetails: 'Second street 2' }, another),
    ]);

    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);
    const kept = first.statusCode === 200 ? 'First street 1' : 'Second street 2';
    expect(stored()).toMatchObject({ printDetails: kept, version: version + 1 });
    expect(code(first.statusCode === 200 ? second : first)).toBe('CONFLICT');
    expect(workshopAudit()).toHaveLength(1);
  });
});

describe('the limits (criterion 46)', () => {
  it('refuse print details over 1,000 characters or 10 lines, and a save without its version', async () => {
    for (const payload of [
      { version: 1, printDetails: 'x'.repeat(PRINT_DETAILS_MAX_LENGTH + 1) },
      { version: 1, printDetails: lines(PRINT_DETAILS_MAX_LINES + 1).join('\n') },
      { version: 1, printDetails: lines(PRINT_DETAILS_MAX_LINES + 1).join('\r\n') },
      // A blank line inside prints, so it counts: 11 lines, though only 10 hold text.
      { version: 1, printDetails: `${lines(PRINT_DETAILS_MAX_LINES - 1).join('\n')}\n\nLast` },
      { printDetails: DETAILS },
      { version: '1', printDetails: DETAILS },
      { version: 1, printDetails: 42 },
    ]) {
      const response = await save(payload);

      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
      expect(code(response)).toBe('VALIDATION_FAILED');
    }
    expect(stored()).toMatchObject({ printDetails: null, version: 1 });
    expect(workshopAudit()).toEqual([]);
  });
});

describe('the permission (criterion 34, decision 9)', () => {
  it('keeps both routes to workshop.edit: every preset but the owner is refused', async () => {
    for (const preset of PRESETS.filter((each) => each !== 'owner')) {
      const headers = await signedInAs(api, { login: preset, presets: [preset] });

      for (const response of [
        await read(headers),
        await save({ version: 1, printDetails: DETAILS }, headers),
      ]) {
        expect(response.statusCode, preset).toBe(403);
        expect(code(response)).toBe('FORBIDDEN');
      }
    }
    expect(stored()).toMatchObject({ printDetails: null, version: 1 });
  });

  it('refuses a user with every other code, and lets one with workshop.edit alone through', async () => {
    const others: PermissionCode[] = PERMISSIONS.filter((each) => each !== 'workshop.edit');
    const allButIt = await signedInAs(api, { login: 'all-but-it', permissions: others });
    const onlyIt = await signedInAs(api, { login: 'only-it', permissions: ['workshop.edit'] });

    for (const response of [
      await read(allButIt),
      await save({ version: 1, printDetails: DETAILS }, allButIt),
    ]) {
      expect(response.statusCode).toBe(403);
      expect(code(response)).toBe('FORBIDDEN');
    }
    expect((await read(onlyIt)).statusCode).toBe(200);
    const response = await save({ version: 1, printDetails: DETAILS }, onlyIt);
    expect(response.statusCode).toBe(200);
    expect(await sessionDetails(onlyIt)).toBe(DETAILS);
  });
});
