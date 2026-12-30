import { randomBytes } from 'node:crypto';
import { lstat, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { syncToDisk } from '../host/index.ts';
import { installId } from '../install-id.ts';
import { GithubFeed } from './feed.ts';
import {
  ManifestError,
  verifyManifest,
  type Channel,
  type Manifest,
  type TrustedKey,
} from './manifest.ts';
import { inRollout } from './rollout.ts';
import { compareVersions, VERSION_PATTERN } from './semver.ts';
import { stageRelease, tidyVersions } from './stage.ts';

export type UpdateLog = {
  info(message: string): void;
  warn(message: string): void;
};

export type UpdaterOptions = {
  /** The version running now. */
  readonly version: string;
  readonly channel: Channel;
  /** Which tarball of a release to take, such as linux-x64. */
  readonly platform: string;
  readonly dataDir: string;
  /** /opt/motoservice/versions, which the service owns (architecture §6). */
  readonly versionsDir: string;
  readonly feedUrl: string;
  readonly keys: readonly TrustedKey[];
  readonly log: UpdateLog;
  /** Stops the server so that the launcher starts the version pending.json asks for. */
  readonly restart: () => void;
  /** The time, in ms since the epoch; tests move it. */
  readonly now?: () => number;
};

/**
 * How long an older version's folder stays after it last changed. install.sh --downgrade puts the
 * older version in place well before pending.json names it, and the server may check meanwhile.
 */
const RECENT_FOLDER_MS = 24 * 60 * 60_000;

export type CheckResult =
  | { readonly outcome: 'no-token' }
  | { readonly outcome: 'installing' }
  | { readonly outcome: 'up-to-date' }
  | { readonly outcome: 'waiting'; readonly version: string; readonly restarting: boolean }
  | { readonly outcome: 'failed'; readonly version: string }
  | { readonly outcome: 'staged'; readonly version: string; readonly restarting: boolean };

/**
 * What the updater reads of the launcher's state.json, which only the launcher writes. It takes
 * whatever the launcher takes (apps/launcher/src/state.ts): `previous` and `failed` may be null.
 */
const stateSchema = z.object({
  current: z.string(),
  previous: z
    .string()
    .nullish()
    .transform((value) => value ?? undefined),
  failed: z
    .array(z.string())
    .nullish()
    .transform((value) => value ?? []),
});

/**
 * One update check (architecture §8, Server): reads the channel manifests, takes the newest
 * version it may install, downloads its tarball, unpacks the bundle into versions/ and asks the
 * launcher for it in pending.json. A canary server also takes stable releases, which are newer
 * than their canaries (release-process §3).
 *
 * Until the owner can choose when to install, which needs the settings, a canary server restarts
 * into the update at once, and a stable one starts it at its next restart, so that an update never
 * interrupts work.
 */
export async function checkForUpdate(options: UpdaterOptions): Promise<CheckResult> {
  const { version, dataDir, versionsDir, platform, log } = options;
  const token = await readToken(dataDir);
  if (token === undefined) return { outcome: 'no-token' };
  if (await installing(versionsDir)) {
    log.warn(
      'install.sh is upgrading this server, or left an upgrade unfinished: updates wait for it. If no install.sh runs, run it again to finish',
    );
    return { outcome: 'installing' };
  }
  const state = stateSchema.parse(
    JSON.parse(await readFile(path.join(dataDir, 'state.json'), 'utf8')),
  );
  let pending = await readPending(dataDir);
  const held = await readHeld(dataDir);
  // install.sh writes pending.json itself, so the updater changes it only while install.sh hasn't
  // started since and the file is as it was read.
  const undisturbed = async (): Promise<boolean> => {
    const now = await readPending(dataDir);
    return (
      !(await installing(versionsDir)) &&
      now?.version === pending?.version &&
      now?.byUpdater === pending?.byUpdater
    );
  };

  // A request for a version that failed here is spent: the launcher never starts it again.
  const spent = pending !== undefined && state.failed.includes(pending.version);

  // Versions that failed go, which install.sh never installs again, and so do older versions
  // except the previous one, unless install.sh may have just put one there to go back to. A newer
  // folder may be one install.sh is about to try, so it stays, as does the one pending.json asks
  // for while that request isn't spent.
  const keep = new Set([version, state.current, state.previous]);
  if (pending !== undefined && !spent) keep.add(pending.version);
  const now = (options.now ?? Date.now)();
  const removed = await tidyVersions(
    versionsDir,
    (candidate, changedAt) =>
      !keep.has(candidate) &&
      (state.failed.includes(candidate) ||
        (compareVersions(candidate, version) < 0 && now - changedAt > RECENT_FOLDER_MS)),
  );
  if (removed.length > 0) log.info(`Removed versions no longer needed: ${removed.join(', ')}`);

  const id = await installId(dataDir);
  const feed = new GithubFeed({ url: options.feedUrl, token, userAgent: `MotoService/${version}` });
  let best: Manifest | undefined;
  // Whether every channel with a key served a manifest, and it was verified.
  let complete = true;
  for (const channel of options.channel === 'canary'
    ? (['canary', 'stable'] as const)
    : (['stable'] as const)) {
    // Without a key for the channel, nothing it serves could be trusted.
    if (!options.keys.some((key) => key.channel === channel)) continue;
    let text: string | undefined;
    try {
      text = await feed.manifest(channel);
    } catch (error) {
      log.warn(`Could not read the ${channel} manifest: ${describe(error)}`);
      complete = false;
      continue;
    }
    if (text === undefined) {
      // Perhaps for a moment only, while a workflow makes the channel's release again.
      complete = false;
      continue;
    }
    let manifest: Manifest;
    try {
      manifest = verifyManifest(text, channel, options.keys);
    } catch (error) {
      if (!(error instanceof ManifestError)) throw error;
      log.warn(`Refused the ${channel} manifest: ${error.message}`);
      complete = false;
      continue;
    }
    const seen = await readSeen(dataDir, log);
    const newest = seen[channel] ?? 0;
    if (manifest.issuedAt < newest) {
      log.warn(
        `Refused the ${channel} manifest: it was signed before one seen already, at ${new Date(newest).toISOString()}`,
      );
      complete = false;
      continue;
    }
    if (manifest.issuedAt > newest) {
      await writeDurably(
        dataDir,
        SEEN_FILE,
        `${JSON.stringify({ ...seen, [channel]: manifest.issuedAt })}\n`,
      );
    }
    if (compareVersions(manifest.version, version) <= 0) continue;
    const reason = refusal(manifest, { version, failed: state.failed, held, id, platform });
    if (reason !== undefined) {
      log.info(`Not updating to ${manifest.version}: ${reason}`);
      continue;
    }
    if (best === undefined || compareVersions(manifest.version, best.version) > 0) best = manifest;
  }

  // A request this updater left for the next restart is withdrawn once it is spent, whatever the
  // channels say. One that isn't is withdrawn once no channel offers this server a newer version,
  // say because the rollout was paused, but never after a check that couldn't read every channel:
  // while a newer version is offered, it stays until that version is staged and replaces it. A
  // request install.sh made is never withdrawn.
  if (
    pending?.byUpdater === true &&
    pending.version !== version &&
    (spent || (best === undefined && complete)) &&
    (await undisturbed())
  ) {
    const withdrawn = pending.version;
    await rm(path.join(dataDir, PENDING_FILE), { force: true });
    await syncToDisk(dataDir);
    pending = undefined;
    log.info(
      spent
        ? `Withdrew the update to ${withdrawn}: it failed to start here`
        : `Withdrew the update to ${withdrawn}: no channel offers it to this server now`,
    );
  }
  if (best === undefined) return { outcome: 'up-to-date' };

  const target = best.platforms[platform];
  if (target === undefined) throw new Error(`${best.version} has no ${platform} build`);
  if (pending?.version === best.version && (await isStaged(versionsDir, best.version))) {
    // On a canary server, a staged request still waiting means the restart into it never came
    // about, so it is asked for again.
    const restarting = options.channel === 'canary' && (await undisturbed());
    if (restarting) {
      log.info(`${best.version} is staged but not started; restarting into it`);
      options.restart();
    }
    return { outcome: 'waiting', version: best.version, restarting };
  }
  const download = path.join(
    versionsDir,
    `.download-${best.version}-${randomBytes(6).toString('hex')}.tar.gz`,
  );
  try {
    log.info(`Downloading ${best.version}`);
    await feed.download(target.url, download, target);
    // install.sh may have started meanwhile, and may be placing this very version.
    if (await installing(versionsDir)) {
      log.info(`Not staging ${best.version}: install.sh has started meanwhile`);
      return { outcome: 'installing' };
    }
    await stageRelease(versionsDir, download, best.version, platform);
  } catch (error) {
    log.warn(`Could not stage ${best.version}: ${describe(error)}`);
    return { outcome: 'failed', version: best.version };
  } finally {
    await rm(download, { force: true });
  }

  if (!(await undisturbed())) {
    log.info(
      `${best.version} is staged, but install.sh has started meanwhile, so it leaves pending.json to it`,
    );
    return { outcome: 'installing' };
  }
  await writePending(dataDir, best.version);
  const restarting = options.channel === 'canary';
  if (restarting) {
    log.info(`${best.version} is ready; restarting into it`);
    options.restart();
  } else {
    log.info(`${best.version} is ready and starts at the next restart`);
  }
  return { outcome: 'staged', version: best.version, restarting };
}

/** Why this server must not take MANIFEST's version, which is newer than its own. */
function refusal(
  manifest: Manifest,
  here: {
    version: string;
    failed: readonly string[];
    held: string | undefined;
    id: string;
    platform: string;
  },
): string | undefined {
  if (here.failed.includes(manifest.version)) return 'it failed to start here before';
  if (here.held !== undefined && compareVersions(manifest.version, here.held) <= 0) {
    return `install.sh --downgrade went back from ${here.held}`;
  }
  if (manifest.paused) return 'its rollout is paused';
  if (!inRollout(here.id, manifest.version, manifest.rolloutPercent)) {
    return 'its rollout does not include this server yet';
  }
  if (
    manifest.minimumVersion !== undefined &&
    compareVersions(here.version, manifest.minimumVersion) < 0
  ) {
    return `it needs ${manifest.minimumVersion} or later first`;
  }
  if (manifest.platforms[here.platform] === undefined) return `it has no ${here.platform} build`;
  return undefined;
}

export type Updater = {
  /** Checks now, or joins the check under way. */
  check(): Promise<CheckResult>;
  stop(): void;
};

/** Checks soon after the server starts, then every CHECK_EVERY_MS (architecture §8). */
export function startUpdater(
  options: UpdaterOptions & { readonly firstCheckAfterMs: number; readonly checkEveryMs: number },
): Updater {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let running: Promise<CheckResult> | undefined;
  let toldNoToken = false;

  const check = (): Promise<CheckResult> => {
    running ??= checkForUpdate(options).finally(() => {
      running = undefined;
    });
    return running;
  };
  const schedule = (delay: number): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      check()
        .then(
          (result) => {
            if (result.outcome === 'no-token' && !toldNoToken) {
              toldNoToken = true;
              options.log.info(
                'There is no feed token, so updates are off: give one with install.sh --feed-token-file',
              );
            }
          },
          (error: unknown) => options.log.warn(`The update check failed: ${describe(error)}`),
        )
        .finally(() => schedule(options.checkEveryMs));
    }, delay);
    timer.unref();
  };
  schedule(options.firstCheckAfterMs);

  return {
    check,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

async function readToken(dataDir: string): Promise<string | undefined> {
  try {
    const token = (await readFile(path.join(dataDir, 'feed-token'), 'utf8')).trim();
    return token === '' ? undefined : token;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * The newest version install.sh --downgrade went back from: the owner left it, so neither it nor
 * an older one comes back by itself (architecture §8, step 7).
 */
async function readHeld(dataDir: string): Promise<string | undefined> {
  try {
    const held = (await readFile(path.join(dataDir, 'downgraded-from'), 'utf8')).trim();
    return VERSION_PATTERN.test(held) ? held : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * Whether install.sh is installing, or left an upgrade unfinished, which the next install.sh
 * finishes first (architecture §6). Its work folders sit next to versions/: .staging.* while it
 * puts a version in place, .retired.* while it moves one aside, and .upgrade from then until the
 * upgrade is kept or put back.
 */
async function installing(versionsDir: string): Promise<boolean> {
  const installDir = path.dirname(versionsDir);
  for (const name of ['.upgrade', '.upgrade.new']) {
    try {
      await lstat(path.join(installDir, name));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const names = await readdir(installDir);
  return names.some((name) => name.startsWith('.staging.') || name.startsWith('.retired.'));
}

/** pending.json, which the launcher reads at its next start (architecture §6). */
const PENDING_FILE = 'pending.json';

/** The version pending.json asks for, if it can be read, and whether this updater asked. */
async function readPending(
  dataDir: string,
): Promise<{ version: string; byUpdater: boolean } | undefined> {
  try {
    const pending: unknown = JSON.parse(await readFile(path.join(dataDir, PENDING_FILE), 'utf8'));
    const { version, by } = (pending ?? {}) as { version?: unknown; by?: unknown };
    return typeof version === 'string' ? { version, byUpdater: by === 'updater' } : undefined;
  } catch {
    return undefined;
  }
}

/** When the newest manifest seen of each channel was signed: a copy older than that is stale. */
const SEEN_FILE = 'manifests-seen.json';

const seenSchema = z.object({
  canary: z.number().optional(),
  stable: z.number().optional(),
});

async function readSeen(dataDir: string, log: UpdateLog): Promise<z.output<typeof seenSchema>> {
  let text: string;
  try {
    text = await readFile(path.join(dataDir, SEEN_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  try {
    return seenSchema.parse(JSON.parse(text));
  } catch {
    // Updates must not stop for good over a damaged file; it is written again below.
    log.warn(`${SEEN_FILE} is damaged, so it starts again from the manifests read now`);
    return {};
  }
}

/**
 * Asks the launcher for VERSION at its next start. The launcher reads only `version`; `by` tells
 * this updater's requests, which it may withdraw, from install.sh's.
 */
async function writePending(dataDir: string, version: string): Promise<void> {
  await writeDurably(dataDir, PENDING_FILE, `${JSON.stringify({ version, by: 'updater' })}\n`);
}

/** Replaces NAME in DIR with TEXT, so that a power loss leaves either the old file or the new. */
async function writeDurably(dir: string, name: string, text: string): Promise<void> {
  const file = path.join(dir, name);
  const temporary = `${file}.${randomBytes(6).toString('hex')}`;
  const handle = await open(temporary, 'wx');
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
  await syncToDisk(dir);
}

async function isStaged(versionsDir: string, version: string): Promise<boolean> {
  try {
    const text = await readFile(path.join(versionsDir, version, 'bundle.json'), 'utf8');
    return (JSON.parse(text) as { version?: unknown }).version === version;
  } catch {
    return false;
  }
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message;
}
