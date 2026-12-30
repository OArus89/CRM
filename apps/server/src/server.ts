import { registerApi } from '@motoservice/api';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createBootstrapApp } from './bootstrap.ts';
import type { HostProfile } from './host/index.ts';
import { httpsUrls, pairingHosts, serverNames } from './server-names.ts';
import { loadTlsMaterial } from './tls-store.ts';
import { registerWebUi } from './web-ui.ts';

export type StartOptions = {
  readonly profile: HostProfile;
  readonly serverVersion: string;
  readonly latestAppVersionCode: number | null;
  readonly logger: FastifyServerOptions['logger'];
};

export type RunningServer = {
  readonly httpsPort: number;
  readonly bootstrapPort: number;
  readonly httpsUrls: readonly string[];
  readonly caCertificatePem: string;
  readonly caFingerprint: string;
  readonly log: FastifyBaseLogger;
  close(): Promise<void>;
};

/** Starts the HTTPS server (web UI and API) and the plain-HTTP bootstrap server. */
export async function startServer(options: StartOptions): Promise<RunningServer> {
  const { dataDir, webDir, config } = options.profile;
  const names = serverNames(config.listen);
  const tls = await loadTlsMaterial(path.join(dataDir, 'tls'), names, new Date());
  // Dual-stack "every interface" unless a listen address restricts it (architecture §6).
  const host = config.listen ?? '::';

  const api = Fastify({
    logger: options.logger,
    https: { key: tls.serverKeyPem, cert: tls.serverChainPem },
  });
  await registerApi(api, {
    serverVersion: options.serverVersion,
    latestAppVersionCode: options.latestAppVersionCode,
  });
  await registerWebUi(api, webDir);
  await api.listen({ port: config.httpsPort, host });

  let bootstrap: FastifyInstance | undefined;
  try {
    const httpsPort = (api.server.address() as AddressInfo).port;
    const urls = httpsUrls(names, httpsPort);
    bootstrap = await createBootstrapApp(
      {
        caCertificatePem: tls.caCertificatePem,
        caFingerprint: tls.caFingerprint,
        httpsUrls: urls,
        pairing: { hosts: pairingHosts(names), httpsPort },
      },
      options.logger,
    );
    await bootstrap.listen({ port: config.bootstrapPort, host });
    const bootstrapPort = (bootstrap.server.address() as AddressInfo).port;
    api.log.info(
      { urls, bootstrapPort, caFingerprint: tls.caFingerprint },
      'MotoService is running',
    );

    const running = bootstrap;
    return {
      httpsPort,
      bootstrapPort,
      httpsUrls: urls,
      caCertificatePem: tls.caCertificatePem,
      caFingerprint: tls.caFingerprint,
      log: api.log,
      close: async () => {
        await Promise.all([api.close(), running.close()]);
      },
    };
  } catch (error) {
    await Promise.all([api.close(), bootstrap?.close()]);
    throw error;
  }
}
