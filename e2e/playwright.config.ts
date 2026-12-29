import { defineConfig, devices } from '@playwright/test';

// Ports apart from `pnpm dev` (8443 and 8088), so that both can run at once.
const HTTPS_PORT = 18443;
const BOOTSTRAP_PORT = 18088;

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
  // The two widths CI checks (release-process §2).
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 768 } },
    },
    {
      name: 'narrow',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 740 },
        isMobile: true,
        hasTouch: true,
      },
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
