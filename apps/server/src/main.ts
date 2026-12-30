// The composition root: `pnpm dev` runs this file directly, and the server bundle is built from it.
import { currentHostProfile } from './host/index.ts';
import { connectToLauncher, RESTART_EXIT_CODE } from './launcher-link.ts';
import { startServer } from './server.ts';
import { TRUSTED_KEYS } from './updates/keys.ts';
import { startUpdater, type Updater } from './updates/updater.ts';
import { SERVER_VERSION } from './version.ts';

const profile = currentHostProfile();
const server = await startServer({
  profile,
  serverVersion: SERVER_VERSION,
  latestAppVersionCode: null,
  logger: true,
});

let updater: Updater | undefined;
let stopping = false;
const shutDown = (code: number): void => {
  if (stopping) return;
  stopping = true;
  updater?.stop();
  server.close().then(
    () => process.exit(code),
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    },
  );
};
const stop = (): void => shutDown(0);
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
connectToLauncher(SERVER_VERSION, stop);

// An installed server updates itself (architecture §8); a development one never does.
if (profile.updates !== undefined) {
  const { config, dataDir, updates } = profile;
  updater = startUpdater({
    version: SERVER_VERSION,
    channel: config.channel,
    platform: updates.platform,
    dataDir,
    versionsDir: updates.versionsDir,
    feedUrl: config.feedUrl,
    keys: TRUSTED_KEYS,
    log: {
      info: (message) => server.log.info(message),
      warn: (message) => server.log.warn(message),
    },
    restart: () => shutDown(RESTART_EXIT_CODE),
    firstCheckAfterMs: 30_000,
    checkEveryMs: config.updateCheckMinutes * 60_000,
  });
}
