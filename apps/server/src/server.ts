import {
  registerApi,
  type BackupService,
  type PairingInfo,
  type SetupCode,
} from '@motoservice/api';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import type { Sqlite } from '@motoservice/db';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { registerAppDownload } from './app-download.ts';
import { readAppRelease } from './app-release.ts';
import { createBootstrapApp } from './bootstrap.ts';
import type { HostProfile } from './host/index.ts';
import { pairingQrText } from './pairing-qr.ts';
import { httpsUrls, pairingHosts, serverNames, siteUrl } from './server-names.ts';
import { loadTlsMaterial } from './tls-store.ts';
import { registerWebUi } from './web-ui.ts';

export type StartOptions = {
  readonly profile: HostProfile;
  /** The workshop's database, opened and migrated (database/open.ts). The caller closes it. */
  readonly database: Sqlite;
  /** The setup code, while the server is not set up (setup-code.ts). */
  readonly setupCode?: SetupCode;
  readonly serverVersion: string;
  readonly logger: FastifyServerOptions['logger'];
  /** The backups, once they run (backups/schedule.ts); undefined before that. */
  readonly backups?: () => BackupService | undefined;
  /** Whether the server runs in safe mode, on an empty DATABASE (architecture §15). */
  readonly safeMode?: boolean;
};

/** Where the HTTPS origin serves the APK (architecture §6). */
export const APP_PATH = '/app/motoservice.apk';

export type RunningServer = {
  readonly httpsPort: number;
  readonly bootstrapPort: number;
  readonly httpsUrls: readonly string[];
  readonly caCertificatePem: string;
  readonly caFingerprint: string;
  readonly log: FastifyBaseLogger;
  close(): Promise<void>;
};

/**
 * Starts the HTTPS server (web UI, API and the app) and the plain-HTTP bootstrap server. The app is
 * the APK the release carries, if any (architecture §13): `latestAppVersionCode` in meta tells
 * phones about it.
 */
export async function startServer(options: StartOptions): Promise<RunningServer> {
  const { dataDir, webDir, appDir, config } = options.profile;
  const appRelease = await readAppRelease(appDir);
  const names = serverNames(config.listen);
  const tls = await loadTlsMaterial(path.join(dataDir, 'tls'), names, new Date());
  // Dual-stack "every interface" unless a listen address restricts it (architecture §6).
  const host = config.listen ?? '::';

  // Known once both servers listen, so that their ports are known (tests take any free ones).
  let pairing: PairingInfo | undefined;

  const api = Fastify({
    logger: options.logger,
    https: { key: tls.serverKeyPem, cert: tls.serverChainPem },
  });
  await registerApi(api, {
    serverVersion: options.serverVersion,
    latestApp: appRelease,
    database: options.database,
    setupCode: options.setupCode,
    pairing: () => pairing,
    backups: options.backups,
    safeMode: options.safeMode,
  });
  await registerAppDownload(api, APP_PATH, appRelease);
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
        appRelease,
      },
      options.logger,
    );
    await bootstrap.listen({ port: config.bootstrapPort, host });
    const bootstrapPort = (bootstrap.server.address() as AddressInfo).port;
    pairing = pairingInfo(pairingHosts(names), httpsPort, bootstrapPort, tls.caFingerprint);
    api.log.info(
      {
        urls,
        bootstrapPort,
        caFingerprint: tls.caFingerprint,
        app: appRelease?.versionName ?? null,
      },
      'MotoService is running',
    );
    // Until the owner decides how a production image's owner gets the code (architecture §19,
    // O14), it is in the journal too, and in a file that install.sh prints.
    if (options.setupCode !== undefined && options.safeMode === true) {
      api.log.warn(
        `Safe mode: the database is damaged. On a PC, open the CRM and restore a backup with the setup code ${options.setupCode.code}`,
      );
    } else if (options.setupCode !== undefined) {
      api.log.info(
        `The setup is not done. On the first PC, open the CRM and set up the workshop with the setup code ${options.setupCode.code}`,
      );
    }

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

/**
 * How a new device finds this server (architecture §7.3, §7.4): the bootstrap page at the likeliest
 * LAN address, and the pairing QR code with a code in it. Without a LAN address, only the CA.
 */
export function pairingInfo(
  hosts: readonly string[],
  httpsPort: number,
  bootstrapPort: number,
  caFingerprint: string,
): PairingInfo {
  const [first, ...rest] = hosts;
  if (first === undefined) return { caFingerprint, bootstrapUrl: null, qrText: () => null };
  return {
    caFingerprint,
    bootstrapUrl: siteUrl('http', first, bootstrapPort),
    qrText: (code) =>
      pairingQrText({ hosts: [first, ...rest], httpsPort, bootstrapPort, caFingerprint, code }),
  };
}
