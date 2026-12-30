import { fileURLToPath } from 'node:url';

/**
 * The committed migrations, as drizzle-kit writes them: packages/db/migrations beside this
 * package's source. The server bundle keeps them in the same place relative to its code,
 * server/main.mjs and migrations/ (packaging/esbuild.ts), so this holds in both.
 */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));
