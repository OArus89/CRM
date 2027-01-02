import { defineConfig, devices } from '@playwright/test';
import { PAIRED_PC, PORT_OFFSET } from './fixtures.ts';

// Ports apart from `pnpm dev` (8443 and 8088), so that both can run at once, and moved by
// E2E_PORT_OFFSET, so that two runs can too.
const HTTPS_PORT = 18443 + PORT_OFFSET;
const BOOTSTRAP_PORT = 18088 + PORT_OFFSET;

export default defineConfig({
  testDir: 'tests',
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: `https://127.0.0.1:${HTTPS_PORT}`,
    // The browser can't be told to trust a CA made for one run. The server tests check the chain.
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
  },
  // The two widths CI checks (release-process §2), each from a PC paired with the shared server,
  // which the setup project sets up first.
  projects: [
    { name: 'setup', testMatch: /global\.setup\.ts/ },
    {
      name: 'desktop',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1366, height: 768 },
        storageState: PAIRED_PC,
      },
      dependencies: ['setup'],
    },
    {
      name: 'narrow',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 740 },
        isMobile: true,
        hasTouch: true,
        storageState: PAIRED_PC,
      },
      dependencies: ['setup'],
    },
  ],
  webServer: {
    command: 'node start-server.ts',
    url: `https://127.0.0.1:${HTTPS_PORT}/api/v1/meta`,
    ignoreHTTPSErrors: true,
    reuseExistingServer: false,
    stdout: 'ignore',
    stderr: 'pipe',
    env: {
      MOTOSERVICE_HTTPS_PORT: String(HTTPS_PORT),
      MOTOSERVICE_BOOTSTRAP_PORT: String(BOOTSTRAP_PORT),
      MOTOSERVICE_LISTEN: '127.0.0.1',
    },
  },
});
