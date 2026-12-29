import { certificateDer, enforceRouteAccess } from '@motoservice/api';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { bootstrapPage, type BootstrapPageData } from './bootstrap-page.ts';

/**
 * The plain-HTTP bootstrap server (architecture §6): what a device can open before it trusts the
 * workshop CA. It serves only public material.
 */
export async function createBootstrapApp(
  data: BootstrapPageData & { readonly caCertificatePem: string },
  logger: FastifyServerOptions['logger'],
): Promise<FastifyInstance> {
  const app = Fastify({ logger });
  enforceRouteAccess(app);
  const page = bootstrapPage(data);
  const caDer = certificateDer(data.caCertificatePem);

  app.get('/', { config: { access: { public: true } } }, (_request, reply) =>
    reply.type('text/html; charset=utf-8').send(page),
  );
  app.get('/ca.crt', { config: { access: { public: true } } }, (_request, reply) =>
    reply
      .type('application/x-x509-ca-cert')
      .header('content-disposition', 'attachment; filename="motoservice-ca.crt"')
      .send(caDer),
  );
  await app.ready();
  return app;
}
