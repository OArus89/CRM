import type { FastifyInstance } from 'fastify';
import { createReadStream } from 'node:fs';
import type { AppRelease } from './app-release.ts';

/**
 * Serves the release's APK at `urlPath` (architecture §13): on the HTTPS origin, where the app
 * downloads its updates over the pinned connection, and on the bootstrap server, for the first
 * install. It is public, as on GitHub Releases: a phone fetches it before it holds any credential,
 * and Android installs an update only if it carries the installed app's signature.
 */
export function registerAppDownload(
  app: FastifyInstance,
  urlPath: string,
  release: AppRelease | null,
): void {
  app.get(urlPath, { config: { access: { public: true } } }, (_request, reply) => {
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
}
