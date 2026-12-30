import rateLimit from '@fastify/rate-limit';
import { ApiError } from '@motoservice/api';
import type { FastifyInstance } from 'fastify';
import { createReadStream } from 'node:fs';
import type { AppRelease } from './app-release.ts';

/**
 * Downloads of the APK that one address may start in a minute. A phone downloads an update once,
 * and a few retries fit; a client that keeps downloading tens of megabytes can't tie up the server.
 */
export const APP_DOWNLOADS_PER_MINUTE = 10;

/**
 * Serves the release's APK at `urlPath` (architecture §13): on the HTTPS origin, where the app
 * downloads its updates over the pinned connection, and on the bootstrap server, for the first
 * install. It is public, as on GitHub Releases: a phone fetches it before it holds any credential,
 * and Android installs an update only if it carries the installed app's signature. Each address
 * may start [APP_DOWNLOADS_PER_MINUTE] downloads a minute; after that it gets 429 RATE_LIMITED.
 */
export async function registerAppDownload(
  app: FastifyInstance,
  urlPath: string,
  release: AppRelease | null,
): Promise<void> {
  // In a scope of its own, so that the limit covers this route only.
  await app.register(async (scope) => {
    await scope.register(rateLimit, {
      max: APP_DOWNLOADS_PER_MINUTE,
      timeWindow: 60_000,
      errorResponseBuilder: (_request, context) =>
        new ApiError('RATE_LIMITED', 429, `Too many downloads: retry in ${context.after}`),
    });
    scope.get(urlPath, { config: { access: { public: true } } }, (_request, reply) => {
      if (release === null) return reply.callNotFound();
      return reply
        .type('application/vnd.android.package-archive')
        .headers({
          'content-length': String(release.size),
          'content-disposition': `attachment; filename="motoservice-${release.versionName}.apk"`,
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
        })
        .send(createReadStream(release.file));
    });
  });
}
