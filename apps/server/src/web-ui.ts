import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Served with every web client response. Built assets need nothing inline, so scripts and styles
 * load only from this origin.
 */
const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
} as const;

/** Vite names files under assets/ by content hash, so a URL there never changes meaning. */
const HASHED_ASSETS = 'assets/';
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Serves the built web client (architecture §12) from the HTTPS origin: files from `webDir`, and
 * index.html for any other path without a file extension, so that client-side routes load.
 *
 * The web client is public, like a login page: it holds no data, and every API call it makes
 * needs a paired device and a session. Paths under /api/ never fall back to it.
 */
export async function registerWebUi(app: FastifyInstance, webDir: string): Promise<void> {
  if (!existsSync(path.join(webDir, 'index.html'))) {
    app.log.warn({ webDir }, 'The web client is not built (pnpm build); only the API is served');
    return;
  }
  // serve: false: the route below, which declares its access, does the serving.
  await app.register(fastifyStatic, { root: webDir, serve: false });

  app.get<{ Params: { '*': string } }>(
    '/*',
    { config: { access: { public: true } } },
    (request, reply) => {
      const file = request.params['*'];
      if (file === 'api' || file.startsWith('api/')) return reply.callNotFound();

      reply.headers(SECURITY_HEADERS);
      if (path.posix.extname(file) === '') {
        return reply.header('cache-control', 'no-cache').sendFile('index.html', {
          cacheControl: false,
        });
      }
      // @fastify/static refuses "..", "." and empty segments in this path.
      return file.startsWith(HASHED_ASSETS)
        ? reply.sendFile(`/${file}`, { maxAge: ONE_YEAR_MS, immutable: true })
        : reply.sendFile(`/${file}`);
    },
  );
}
