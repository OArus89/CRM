// The composition root: `pnpm dev` runs this file directly, and the server bundle is built from it.
import { setupStage } from '@motoservice/api';
import { closeDatabase, loadMigrations, MIGRATIONS_DIR } from '@motoservice/db';
import {
  finishRestoreAtStart,
  forgetRestore,
  readRestoreResult,
  resumeRestore,
} from './backups/restore.ts';
import { startBackups, type Backups } from './backups/schedule.ts';
import { keepChangesOnceCurrent, openServiceDatabase } from './database/open.ts';
import { currentHostProfile } from './host/index.ts';
import { readLauncherState, readPending } from './launcher-files.ts';
import { connectToLauncher, RESTART_EXIT_CODE } from './launcher-link.ts';
import { startServer } from './server.ts';
import { prepareSetupCode } from './setup-code.ts';
import { TRUSTED_KEYS } from './updates/keys.ts';
import { startUpdater, type Updater } from './updates/updater.ts';
import { SERVER_VERSION } from './version.ts';

const profile = currentHostProfile();
const migrations = loadMigrations(MIGRATIONS_DIR);
const startLog = {
  info: (message: string) => console.log(message),
  warn: (message: string) => console.warn(message),
};
// A restore asked for, or one a power loss cut short, before the database opens (architecture §15).
const restore = await resumeRestore({ dataDir: profile.dataDir, log: startLog });
// An installed server runs under the launcher, whose files say which changes to the database to
// keep; a development one doesn't.
const launcher =
  profile.updates === undefined
    ? undefined
    : {
        state: await readLauncherState(profile.dataDir),
        pending: await readPending(profile.dataDir),
      };
// Before the server listens and reports ready (architecture §8, step 5).
const database = await openServiceDatabase({
  dataDir: profile.dataDir,
  version: SERVER_VERSION,
  migrations,
  launcher,
  log: (message) => console.log(message),
});
// Before anything is served: the backup's sessions end, and what was revoked since stays revoked.
// A trial of an update keeps the record of the restore until it is current.
const unfinishedRestore =
  restore.kind === 'restored'
    ? await finishRestoreAtStart({
        dataDir: profile.dataDir,
        database,
        state: restore.state,
        version: SERVER_VERSION,
        launcher,
        log: startLog,
      })
    : undefined;
// Before the server listens, so that install.sh finds it once the server is ready.
const setupCode = await prepareSetupCode(profile.dataDir, setupStage(database) !== 'done');
// The backups, once they run: the API answers 503 until then.
const running: { backups?: Backups } = {};
const server = await startServer({
  profile,
  database,
  setupCode,
  serverVersion: SERVER_VERSION,
  logger: true,
  backups: () => running.backups,
});
// The day's backup (architecture §15), looked for a minute after the start, then every ten.
const backups = startBackups({
  db: database,
  dataDir: profile.dataDir,
  appVersion: SERVER_VERSION,
  migrations,
  log: {
    info: (message) => server.log.info(message),
    warn: (message) => server.log.warn(message),
  },
  firstCheckAfterMs: 60_000,
  checkEveryMs: 10 * 60_000,
  lastRestore: await readRestoreResult(profile.dataDir),
  // The launcher starts it again; `pnpm dev` waits for a change or a start by hand.
  restart: () => {
    shutDown(RESTART_EXIT_CODE);
  },
});
running.backups = backups;

let updater: Updater | undefined;
let stopping = false;
/**
 * How long closing may take: less than the launcher gives a server told to stop (STOP_GRACE_MS in
 * apps/launcher/src/launcher.ts, 10 s), so that the server exits by itself first.
 */
const CLOSE_GRACE_MS = 8_000;
const shutDown = (code: number): void => {
  if (stopping) return;
  stopping = true;
  // Not waited for: a download under way must not hold up the exit.
  void updater?.stop();
  // A request that never ends must not keep the server from exiting, nor a restart from happening.
  setTimeout(() => process.exit(code), CLOSE_GRACE_MS).unref();
  // The exit code is the request to the launcher, so it stands even when closing fails. A backup
  // under way finishes first, unless it takes longer than the grace.
  Promise.all([server.close(), backups.stop()])
    .then(() => closeDatabase(database))
    .then(
      () => process.exit(code),
      (error: unknown) => {
        console.error(error);
        process.exit(code);
      },
    );
};
const stop = (): void => shutDown(0);
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
connectToLauncher(SERVER_VERSION, stop);

// Its changes to the database are tentative until the launcher, told it is ready, makes it current,
// and so is a restore it finished.
if (profile.updates !== undefined) {
  keepChangesOnceCurrent({
    dataDir: profile.dataDir,
    version: SERVER_VERSION,
    log: (message) => server.log.warn(message),
  })
    .then(async (current) => {
      if (current && unfinishedRestore !== undefined) {
        await forgetRestore(profile.dataDir, unfinishedRestore, {
          info: (message) => server.log.info(message),
          warn: (message) => server.log.warn(message),
        });
      }
    })
    .catch((error: unknown) => server.log.error(error));
}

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
