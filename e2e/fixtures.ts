// What the tests share: the workshop's owner, signing in, and servers of their own.
import { request, test as base, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** The exit code that asks to be started again, as for a restore (apps/server/src/launcher-link.ts). */
const RESTART_EXIT_CODE = 75;

/** The owner a new server makes, whose password must be changed first (architecture §6). */
export const ADMIN = { login: 'admin', password: 'admin' } as const;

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

/**
 * How far this run moves its ports from the usual ones, from E2E_PORT_OFFSET: runs at once from
 * separate worktrees each need ports of their own. A multiple of 100 below 1000, so that no run's
 * shared server meets another run's servers of single tests, which start at 19443.
 */
export const PORT_OFFSET = portOffsetOf(process.env.E2E_PORT_OFFSET);

function portOffsetOf(value: string | undefined): number {
  if (value === undefined || value === '') return 0;
  const offset = Number(value);
  if (!Number.isInteger(offset) || offset < 0 || offset >= 1000 || offset % 100 !== 0) {
    throw new Error(`E2E_PORT_OFFSET must be 0, 100, 200 and so on up to 900, not ${value}`);
  }
  return offset;
}

/** Below Tailwind's lg breakpoint, the menu is behind a button. */
export const narrow = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 1024;

/** A server of a test's own, whose owner has not finished its setup: its address. */
export interface FreshServer {
  readonly baseURL: string;
  /** Its data folder. */
  readonly dataDir: string;
  /** Stops the server, makes CHANGE to its data folder while it is stopped, and starts it again. */
  restart(change?: () => Promise<void>): Promise<void>;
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
    const httpsPort = 19_443 + PORT_OFFSET + testInfo.parallelIndex * 2;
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
    try {
      await serving(baseURL, () => server?.exitCode !== null);
      await use({
        baseURL,
        dataDir,
        restart: async (change) => {
          stopping = true;
          server?.kill();
          await exited;
          await change?.();
          stopping = false;
          launch();
          await serving(baseURL, () => server?.exitCode !== null);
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

/**
 * Finishes the setup of SERVER through the API, as its first PC does: signed in as admin, which
 * pairs it, the owner chooses OWNER's name, login and password. PAGE is then signed in as OWNER.
 */
export async function setUp(page: Page, server: FreshServer): Promise<void> {
  const signedIn = await page.request.post(`${server.baseURL}/api/v1/auth/sign-in`, {
    data: ADMIN,
  });
  if (signedIn.status() !== 200) throw new Error(`Signing in failed: ${signedIn.status()}`);
  const finished = await page.request.post(`${server.baseURL}/api/v1/setup/finish`, {
    data: {
      workshop: { name: 'E2E workshop', timezone: TIME_ZONE },
      owner: OWNER,
    },
  });
  if (finished.status() !== 200) throw new Error(`Setting up failed: ${finished.status()}`);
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
