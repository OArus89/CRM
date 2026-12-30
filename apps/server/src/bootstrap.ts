import { certificateDer, enforceRouteAccess } from '@motoservice/api';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { registerAppDownload } from './app-download.ts';
import type { AppRelease } from './app-release.ts';
import { bootstrapPage, type BootstrapPageData } from './bootstrap-page.ts';
import { pairingQrText } from './pairing-qr.ts';

export type BootstrapData = Omit<BootstrapPageData, 'pairingQr' | 'app'> & {
  readonly caCertificatePem: string;
  /** Where a phone reaches the HTTPS server (pairingHosts), for the pairing QR code. */
  readonly pairing: { readonly hosts: readonly string[]; readonly httpsPort: number };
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
  const caDer = certificateDer(data.caCertificatePem);
  // The pairing QR code links to this page, so the page waits for the port it listens on.
  let page: string | undefined;

  app.get('/', { config: { access: { public: true } } }, (_request, reply) => {
    page ??= bootstrapPage({
      caFingerprint: data.caFingerprint,
      httpsUrls: data.httpsUrls,
      pairingQr: pairingQr(data, listeningPort(app)),
      app: data.appRelease ?? undefined,
    });
    return reply.type('text/html; charset=utf-8').send(page);
  });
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

function listeningPort(app: FastifyInstance): number {
  const address = app.server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The bootstrap server answers only once it listens on a port');
  }
  return address.port;
}

function pairingQr(data: BootstrapData, bootstrapPort: number): string | undefined {
  const [first, ...rest] = data.pairing.hosts;
  if (first === undefined) return undefined;
  return pairingQrText({
    hosts: [first, ...rest],
    httpsPort: data.pairing.httpsPort,
    bootstrapPort,
    caFingerprint: data.caFingerprint,
  });
}
