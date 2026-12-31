// Sets the shared server up once, as the first PC would, and keeps that PC's pairing for the
// tests: each signs in for itself (fixtures.ts), so that signing out in one ends no other's session.
import { expect, test as setup } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { OWNER, PAIRED_PC, TIME_ZONE } from '../fixtures.ts';

setup('set up the shared server', async ({ request }) => {
  const code = await readFile(path.join(import.meta.dirname, '../.data/setup-code'), 'utf8');

  const response = await request.post('/api/v1/setup', {
    data: {
      code: code.trim(),
      workshop: { name: 'E2E workshop', timezone: TIME_ZONE },
      owner: OWNER,
      device: { name: 'E2E PC' },
    },
  });
  expect(response.status()).toBe(200);
  // The PC's first request with what it got: the setup is done, and its code spent.
  expect((await request.get('/api/v1/auth/session')).status()).toBe(200);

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
