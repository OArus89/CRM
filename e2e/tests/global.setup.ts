// Sets the shared server up once, as the first PC would, and keeps that PC's pairing for the
// tests: each signs in for itself (fixtures.ts), so that signing out in one ends no other's session.
import { expect, test as setup } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ADMIN, OWNER, PAIRED_PC, TIME_ZONE } from '../fixtures.ts';

setup('set up the shared server', async ({ request }) => {
  // Signed in as the owner the server made, which pairs the PC, the owner finishes the setup.
  expect((await request.post('/api/v1/auth/sign-in', { data: ADMIN })).status()).toBe(200);
  const response = await request.post('/api/v1/setup/finish', {
    data: { workshop: { name: 'E2E workshop', timezone: TIME_ZONE }, owner: OWNER },
  });
  expect(response.status()).toBe(200);
  expect((await request.get('/api/v1/setup')).ok()).toBe(true);

  const state = await request.storageState();
  await mkdir(path.dirname(PAIRED_PC), { recursive: true });
  await writeFile(
    PAIRED_PC,
    JSON.stringify({
      ...state,
      cookies: state.cookies.filter(({ name }) => name === 'motoservice_device'),
    }),
  );
});
