// Starts the server for a Playwright run, with the built web client and a fresh data directory.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const webDir = path.join(import.meta.dirname, '../apps/web/dist');
if (!existsSync(path.join(webDir, 'index.html'))) {
  console.error('The web client is not built: run pnpm build before pnpm test:e2e.');
  process.exit(1);
}

// The shared server's folder is emptied at the start, not at the end: on Windows, Playwright stops
// the server without giving it a chance to clean up. The ports already rule out two runs at once
// on one folder, which is the worktree's own: a run from another worktree moves its ports with
// E2E_PORT_OFFSET. A test that needs a server of its own, not set up yet, starts one on a new
// folder of its own (E2E_DATA_DIR, fixtures.ts), which stays as it is when that server starts
// again.
const ownFolder = process.env.E2E_DATA_DIR;
const dataDir = ownFolder ?? path.join(import.meta.dirname, '.data');
if (ownFolder === undefined) rmSync(dataDir, { recursive: true, force: true });
process.env.MOTOSERVICE_DATA_DIR = dataDir;
process.env.MOTOSERVICE_WEB_DIR = webDir;

// An app to offer phones, as a release bundle carries one (architecture §6).
const appDir = path.join(dataDir, 'app');
const apk = Buffer.from('Not an APK: the e2e tests only check how the server describes it.');
mkdirSync(appDir, { recursive: true });
writeFileSync(path.join(appDir, 'motoservice.apk'), apk);
writeFileSync(
  path.join(appDir, 'app.json'),
  JSON.stringify({
    versionName: '1.4.0-canary.7',
    versionCode: 10_400_007,
    sha256: createHash('sha256').update(apk).digest('hex'),
    size: apk.length,
  }),
);
process.env.MOTOSERVICE_APP_DIR = appDir;

// Loaded by URL, so that this package doesn't type-check the server's sources.
await import(new URL('../apps/server/src/main.ts', import.meta.url).href);
