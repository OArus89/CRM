// The composition root: `pnpm dev` runs this file directly, and the server bundle is built from it.
import { createDefaultSetup } from '@motoservice/api';
import {
  applyMigrations,
  closeDatabase,
  loadMigrations,
  MIGRATIONS_DIR,
  openDatabase,
  planMigrations,
  type Migration,
  type Sqlite,
} from '@motoservice/db';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import {
  concludeRestoreAtStart,
  forgetRestore,
  readRestoreResult,
  resumeRestore,
  type RestoredState,
} from './backups/restore.ts';
import { startBackups, type Backups } from './backups/schedule.ts';
import { finishGoingBackAtStart } from './database/going-back.ts';
import { keepChangesOnceCurrent, openServiceDatabase, startsInSafeMode } from './database/open.ts';
import { currentHostProfile } from './host/index.ts';
import { readLauncherState, readPending } from './launcher-files.ts';
import { connectToLauncher, RESTART_EXIT_CODE } from './launcher-link.ts';
import { startServer } from './server.ts';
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
// Before the server listens and reports ready (architecture §8, step 5). On a damaged database, the
// current version starts in safe mode, which leaves it alone and offers only to restore a backup
// (architecture §15); a trial of an update fails, and the launcher starts the current one.
let database: Sqlite;
let safeMode = false;
try {
  database = await openServiceDatabase({
    dataDir: profile.dataDir,
    version: SERVER_VERSION,
    migrations,
    launcher,
    log: (message) => console.log(message),
  });
} catch (error) {
  if (!startsInSafeMode(error, launcher, SERVER_VERSION)) throw error;
  console.error(
    `${(error as Error).message}. The server starts in safe mode: it serves none of the workshop's data, and offers to restore a backup to a PC signed in as admin, with the password admin`,
  );
  safeMode = true;
  database = emptyDatabase(migrations);
}
// Before anything is served: the backup's sessions end, and what was revoked since stays revoked.
// A trial of an update keeps the record of the restore until it is current. A restored database
// that is damaged leaves the restore failed, and another backup to restore.
let unfinishedRestore: RestoredState | undefined;
if (restore.kind === 'restored') {
  unfinishedRestore = await concludeRestoreAtStart({
    dataDir: profile.dataDir,
    database,
    state: restore.state,
    version: SERVER_VERSION,
    launcher,
    safeMode,
    log: startLog,
  });
}
// Before anything is served, as after a restore: after going back by hand, everyone signs in
// again, and what was taken away since the copy put back was made stays taken away (ADR 0002).
// After a restore's conclusion, should both meet: the database going back replaced is the newest.
if (!safeMode) {
  await finishGoingBackAtStart({
    dataDir: profile.dataDir,
    database,
    version: SERVER_VERSION,
    log: startLog,
  });
}
// Before the server listens: a new server sets itself up, with the owner admin, whose password is
// admin and must be changed first (architecture §6, First run). So does the empty database of
// safe mode, where that owner restores a backup.
await createDefaultSetup(database, Date.now());
// Servers before #93 kept a setup code in this file until the setup was done; none is needed now.
await rm(path.join(profile.dataDir, 'setup-code'), { force: true });
// The backups, once they run: the API answers 503 until then.
const running: { backups?: Backups } = {};
const server = await startServer({
  profile,
  database,
  serverVersion: SERVER_VERSION,
  logger: true,
  backups: () => running.backups,
  safeMode,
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
  safeMode,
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
// and so is a restore it finished. Safe mode starts only on the current version, and changes none.
if (profile.updates !== undefined && !safeMode) {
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

// An installed server updates itself (architecture §8); a development one never does, nor one in
// safe mode: an update would find the same damage and fail to start, and the launcher never tries
// a version that failed again, not even once a restore brought the data back.
if (profile.updates !== undefined && !safeMode) {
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

/**
 * The database of a server in safe mode: an empty one in memory, migrated, so that the server
 * serves as one that waits for its setup, and nothing it does reaches the workshop's files. The
 * server then sets it up as a new server's, with the owner admin.
 */
function emptyDatabase(all: readonly Migration[]): Sqlite {
  const db = openDatabase(':memory:');
  applyMigrations(db, planMigrations(db, all), Date.now());
  return db;
}
