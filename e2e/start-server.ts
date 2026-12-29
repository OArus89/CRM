// Starts the server for a Playwright run, with the built web client and a fresh data directory.
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';

const webDir = path.join(import.meta.dirname, '../apps/web/dist');
if (!existsSync(path.join(webDir, 'index.html'))) {
  console.error('The web client is not built: run pnpm build before pnpm test:e2e.');
  process.exit(1);
}

// Emptied at the start, not at the end: on Windows, Playwright stops the server without giving it
// a chance to clean up. The fixed ports already rule out two runs at once.
const dataDir = path.join(import.meta.dirname, '.data');
rmSync(dataDir, { recursive: true, force: true });
process.env.MOTOSERVICE_DATA_DIR = dataDir;
process.env.MOTOSERVICE_WEB_DIR = webDir;

// Loaded by URL, so that this package doesn't type-check the server's sources.
await import(new URL('../apps/server/src/main.ts', import.meta.url).href);
