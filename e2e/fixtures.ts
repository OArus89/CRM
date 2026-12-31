// What the tests share: the workshop's owner, signing in, and servers of their own.
import { request, test as base, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** The exit code that asks to be started again, as for a restore (apps/server/src/launcher-link.ts). */
const RESTART_EXIT_CODE = 75;

/** The owner the setup project creates on the shared server (tests/global.setup.ts). */
export const OWNER = {
  displayName: 'E2E Owner',
  login: 'owner',
  password: 'e2e-password-2026',
} as const;

/** The workshop's time zone, on the shared server and on every server a test sets up. */
export const TIME_ZONE = 'Europe/Moscow';

/** The browser state the setup project leaves: a PC paired with the shared server, signed out. */
export const PAIRED_PC = path.join(import.meta.dirname, '.auth', 'paired-pc.json');

/** A browser that has never reached the server: no cookies at all. */
export const NEW_PC = { cookies: [], origins: [] };

/** Below Tailwind's lg breakpoint, the menu is behind a button. */
export const narrow = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 1024;

/** A server of a test's own, which no one has set up: its address, and its setup code. */
export interface FreshServer {
  readonly baseURL: string;
  readonly code: string;
  /** Its data folder. */
  readonly dataDir: string;
  /**
   * Stops the server, makes CHANGE to its data folder while it is stopped, and starts it again:
   * the setup code it then has, as a server that is not set up, or is in safe mode, makes one.
   */
  restart(change?: () => Promise<void>): Promise<string>;
}

export const test = base.extend<{ signedIn: boolean; freshServer: FreshServer }>({
  /** Whether the test starts signed in as the owner, in a session of its own. */
  signedIn: [true, { option: true }],
  page: async ({ page, signedIn }, use) => {
    if (signedIn) {
      // Through the page's own cookies: the session cookie lands in its browser. Every test signs
      // in on the same paired PC, and the server counts a sign-in against the PC as failed until
      // it succeeds (throttle.ts): one turned away while other tests' are checked tries again.
      for (let attempt = 1; ; attempt += 1) {
        const response = await page.request.post('/api/v1/auth/sign-in', {
          data: { login: OWNER.login, password: OWNER.password },
        });
        if (response.ok()) break;
        if (response.status() !== 429 || attempt === 40) {
          throw new Error(`Signing in failed: ${response.status()}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    await use(page);
  },
  // eslint-disable-next-line no-empty-pattern -- Playwright reads what a fixture needs from it.
  freshServer: async ({}, use, testInfo) => {
    // Ports apart from the shared server's, one pair for each worker running at once.
    const httpsPort = 19_443 + testInfo.parallelIndex * 2;
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-e2e-'));
    // As the launcher does, a server that asks to be started again starts again, on its data.
    let stopping = false;
    let server: ChildProcess | undefined;
    let exited: Promise<unknown> = Promise.resolve();
    const launch = (): void => {
      const child = spawn(process.execPath, ['start-server.ts'], {
        cwd: import.meta.dirname,
        env: {
          ...process.env,
          MOTOSERVICE_HTTPS_PORT: String(httpsPort),
          MOTOSERVICE_BOOTSTRAP_PORT: String(httpsPort + 1),
          MOTOSERVICE_LISTEN: '127.0.0.1',
          E2E_DATA_DIR: dataDir,
        },
        stdio: 'ignore',
      });
      server = child;
      exited = once(child, 'exit').then(([code]) => {
        if (!stopping && code === RESTART_EXIT_CODE) launch();
      });
    };
    launch();
    const baseURL = `https://127.0.0.1:${httpsPort}`;
    // Written before the server listens (architecture §6, First run), and gone once it is set up.
    const setupCode = async () =>
      (await readFile(path.join(dataDir, 'setup-code'), 'utf8').catch(() => '')).trim();
    try {
      await serving(baseURL, () => server?.exitCode !== null);
      await use({
        baseURL,
        code: await setupCode(),
        dataDir,
        restart: async (change) => {
          stopping = true;
          server?.kill();
          await exited;
          await change?.();
          stopping = false;
          launch();
          await serving(baseURL, () => server?.exitCode !== null);
          return setupCode();
        },
      });
    } finally {
      stopping = true;
      server?.kill();
      await exited;
      await rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
    }
  },
});

/** Sets SERVER up through the API, as its first PC: PAGE is then signed in on it as the owner. */
export async function setUp(page: Page, server: FreshServer): Promise<void> {
  const response = await page.request.post(`${server.baseURL}/api/v1/setup`, {
    data: {
      code: server.code,
      workshop: { name: 'E2E workshop', timezone: TIME_ZONE },
      owner: OWNER,
      device: { name: 'Front desk' },
    },
  });
  if (response.status() !== 200) throw new Error(`Setting up failed: ${response.status()}`);
}

/** Waits until the server at BASE_URL answers, unless it has STOPPED. */
async function serving(baseURL: string, stopped: () => boolean): Promise<void> {
  const client = await request.newContext({ baseURL, ignoreHTTPSErrors: true });
  try {
    for (let attempt = 0; attempt < 150; attempt += 1) {
      if (stopped()) throw new Error(`The server for ${baseURL} stopped`);
      const ok = await client
        .get('/api/v1/meta', { timeout: 1_000 })
        .then((response) => response.ok())
        .catch(() => false);
      if (ok) return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`The server for ${baseURL} never answered`);
  } finally {
    await client.dispose();
  }
}

export { expect } from '@playwright/test';
