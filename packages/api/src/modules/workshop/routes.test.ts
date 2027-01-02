import { errorResponse, session } from '@motoservice/contracts';
import { ormOf, schema } from '@motoservice/db';
import { PRINT_DETAILS_MAX_LENGTH, PRINT_DETAILS_MAX_LINES } from '@motoservice/domain';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { buildTestApi, signedInAs } from '../../testing.ts';

const api = await buildTestApi();
const { app } = api;
afterAll(() => app.close());

/** The owner, who alone holds workshop.edit among the presets (decision 9). */
const owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });

function code(response: { json: () => unknown }): string {
  return errorResponse.parse(response.json()).error.code;
}

function save(payload: object, headers = owner) {
  return app.inject({ method: 'PATCH', url: '/api/v1/workshop', headers, payload });
}

// The contracts of #158: #163 replaces the stubs and these tests.
describe('the routes of the workshop', () => {
  it('answer NOT_IMPLEMENTED until #163 lands, once a request passes its schema', async () => {
    const lines = Array.from({ length: PRINT_DETAILS_MAX_LINES }, (_, n) => `Line ${n + 1}`);

    for (const response of [
      await app.inject({ method: 'GET', url: '/api/v1/workshop', headers: owner }),
      await save({ version: 1, printDetails: lines.join('\n') }),
      await save({ version: 1, printDetails: 'x'.repeat(PRINT_DETAILS_MAX_LENGTH) }),
      // Blank lines around the text print as nothing, and count for nothing.
      await save({ version: 1, printDetails: `\n\n${lines.join('\r\n')}\n\n` }),
      await save({ version: 1, printDetails: null }),
      await save({ version: 1, printDetails: '  ' }),
    ]) {
      expect(response.statusCode, response.body).toBe(501);
      expect(code(response)).toBe('NOT_IMPLEMENTED');
    }
  });

  it('refuse print details over 1,000 characters or 10 lines', async () => {
    const lines = Array.from({ length: PRINT_DETAILS_MAX_LINES + 1 }, (_, n) => `Line ${n + 1}`);

    for (const response of [
      await save({ version: 1, printDetails: 'x'.repeat(PRINT_DETAILS_MAX_LENGTH + 1) }),
      await save({ version: 1, printDetails: lines.join('\n') }),
      await save({ printDetails: 'Main street 1' }),
    ]) {
      expect(response.statusCode).toBe(400);
      expect(code(response)).toBe('VALIDATION_FAILED');
    }
  });

  it('keep the print details with the owner (decision 9)', async () => {
    const receptionist = await signedInAs(api, {
      login: 'receptionist',
      presets: ['receptionist'],
    });

    const response = await save({ version: 1, printDetails: 'Main street 1' }, receptionist);

    expect(response.statusCode).toBe(403);
    expect(code(response)).toBe('FORBIDDEN');
  });

  it("give the session the workshop's print details", async () => {
    ormOf(api.db)
      .update(schema.workshops)
      .set({ printDetails: 'Main street 1\nPhone 000' })
      .where(eq(schema.workshops.id, api.workshopId))
      .run();

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: owner,
    });

    expect(session.parse(response.json()).workshop).toMatchObject({
      printDetails: 'Main street 1\nPhone 000',
    });
  });
});
