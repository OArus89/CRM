import { certificateDer, enforceRouteAccess } from '@motoservice/api';
import type { ErrorResponse } from '@motoservice/contracts';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { registerAppDownload } from './app-download.ts';
import type { AppRelease } from './app-release.ts';
import { bootstrapPage, type BootstrapPageData } from './bootstrap-page.ts';

export type BootstrapData = Omit<BootstrapPageData, 'app'> & {
  readonly caCertificatePem: string;
  /** The APK for a phone's first install, if the release carries one. */
  readonly appRelease: AppRelease | null;
};

/** Where the bootstrap page offers the APK. */
export const BOOTSTRAP_APP_PATH = '/motoservice.apk';

/**
 * The plain-HTTP bootstrap server (architecture §6): what a device can open before it trusts the
 * workshop CA. It serves only public material.
 */
export async function createBootstrapApp(
  data: BootstrapData,
  logger: FastifyServerOptions['logger'],
): Promise<FastifyInstance> {
  const app = Fastify({ logger });
  enforceRouteAccess(app);
  // Fastify's own handler would log the whole URL, query string and all, which the request log
  // leaves out (request-log.ts). Set before the routes, so that the app download's scope has it.
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({
      error: { code: 'NOT_FOUND', message: 'No such page' },
    } satisfies ErrorResponse),
  );
  const caDer = certificateDer(data.caCertificatePem);
  const page = bootstrapPage({
    caFingerprint: data.caFingerprint,
    httpsUrls: data.httpsUrls,
    app: data.appRelease ?? undefined,
  });

  app.get('/', { config: { access: { public: true } } }, (_request, reply) =>
    reply.type('text/html; charset=utf-8').send(page),
  );
  app.get('/ca.crt', { config: { access: { public: true } } }, (_request, reply) =>
    reply
      .type('application/x-x509-ca-cert')
      .header('content-disposition', 'attachment; filename="motoservice-ca.crt"')
      .send(caDer),
  );
  await registerAppDownload(app, BOOTSTRAP_APP_PATH, data.appRelease);
  await app.ready();
  return app;
}
