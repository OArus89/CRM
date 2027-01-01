import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import * as tar from 'tar';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { signManifest, type Channel, type Manifest, type TrustedKey } from './manifest.ts';
import { checkForUpdate, startUpdater, type UpdaterOptions } from './updater.ts';

const TOKEN = 'ci-feed-token';
const DAY_MS = 24 * 60 * 60_000;
const PLATFORM = 'linux-x64';
const canaryPair = generateKeyPairSync('ed25519');
const stablePair = generateKeyPairSync('ed25519');
const KEYS: TrustedKey[] = [
  { id: 'canary-1', channel: 'canary', publicKey: canaryPair.publicKey },
  { id: 'stable-1', channel: 'stable', publicKey: stablePair.publicKey },
];

type Reply = { status: number; headers?: Record<string, string>; body?: string | Buffer };

/**
 * A feed like GitHub's: the API (feed) wants the token, or no token at all for a public repository,
 * and redirects asset downloads to its file host (files), another origin. Both serve the same
 * routes.
 */
const routes = new Map<string, () => Reply>();
const requests: {
  server: 'feed' | 'files';
  path: string;
  authorization: string | undefined;
}[] = [];
let publicRepository = false;
let feed: http.Server;
let files: http.Server;
let base: string;
let filesBase: string;

let root: string;
let dataDir: string;
let versionsDir: string;
const tarballs = new Map<string, Buffer>();

async function makeTarball(version: string): Promise<Buffer> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-release-'));
  const top = `motoservice-${version}-${PLATFORM}`;
  const files: Record<string, string> = {
    'install.sh': '#!/bin/sh\n',
    'bundle/bundle.json': JSON.stringify({ version, platform: PLATFORM }),
    'bundle/node/bin/node': 'not really node',
    'bundle/server/main.mjs': '',
    'bundle/web/index.html': '<!doctype html>',
  };
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, top, name)), { recursive: true });
    await writeFile(path.join(dir, top, name), content);
  }
  const file = path.join(dir, 'release.tar.gz');
  await tar.c({ gzip: true, file, cwd: dir, portable: true }, [top]);
  const bytes = await readFile(file);
  await rm(dir, { recursive: true, force: true });
  return bytes;
}

function json(value: unknown): Reply {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
  };
}

/** Offers VERSION's tarball as an asset of its release; returns what a manifest says of it. */
function offer(version: string, bytes = tarballs.get(version)): Manifest['platforms'][string] {
  if (bytes === undefined) throw new Error(`no tarball for ${version}`);
  routes.set(`/repos/test/releases/assets/${version}`, () => ({
    status: 302,
    headers: { location: `${filesBase}/files/${version}.tar.gz` },
  }));
  routes.set(`/files/${version}.tar.gz`, () => ({ status: 200, body: bytes }));
  return {
    url: `${base}/repos/test/releases/assets/${version}`,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

let signedAt = 1_767_000_000_000;

function manifest(channel: Channel, version: string, changes: Partial<Manifest> = {}): Manifest {
  signedAt += 1000;
  return {
    format: 1,
    channel,
    issuedAt: signedAt,
    version,
    rolloutPercent: 100,
    paused: false,
    notes: '',
    platforms: { [PLATFORM]: offer(version) },
    ...changes,
  };
}

/** Publishes TEXT, or MANIFEST signed with its channel's key, as the channel's manifest. */
function publish(channel: Channel, content: Manifest | string, key?: KeyObject): void {
  const text =
    typeof content === 'string'
      ? content
      : signManifest(
          content,
          `${channel}-1`,
          key ?? (channel === 'canary' ? canaryPair : stablePair).privateKey,
        );
  routes.set(`/repos/test/releases/tags/channel-${channel}`, () =>
    json({
      assets: [{ name: `${channel}.json`, url: `${base}/repos/test/releases/assets/${channel}` }],
    }),
  );
  routes.set(`/repos/test/releases/assets/${channel}`, () => ({
    status: 302,
    headers: { location: `${filesBase}/files/${channel}.json` },
  }));
  routes.set(`/files/${channel}.json`, () => ({ status: 200, body: text }));
}

type Run = { logs: string[]; restarts: number };

function options(run: Run, changes: Partial<UpdaterOptions> = {}): UpdaterOptions {
  return {
    version: '1.0.0',
    channel: 'canary',
    platform: PLATFORM,
    dataDir,
    versionsDir,
    feedUrl: `${base}/repos/test`,
    keys: KEYS,
    log: {
      info: (message) => run.logs.push(message),
      warn: (message) => run.logs.push(`warning: ${message}`),
    },
    restart: () => {
      run.restarts += 1;
    },
    ...changes,
  };
}

async function check(changes: Partial<UpdaterOptions> = {}) {
  const run: Run = { logs: [], restarts: 0 };
  const result = await checkForUpdate(options(run, changes));
  return { result, ...run };
}

async function pending(): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path.join(dataDir, 'pending.json'), 'utf8'));
  } catch {
    return undefined;
  }
}

async function versions(): Promise<string[]> {
  return (await readdir(versionsDir)).sort();
}

function serve(server: 'feed' | 'files'): http.Server {
  return http.createServer((request, response) => {
    const url = request.url ?? '';
    if (url === '/repos/test' && !routes.has(url)) routes.set(url, () => json({ private: true }));
    requests.push({ server, path: url, authorization: request.headers.authorization });
    const route = routes.get(url);
    const api = url.startsWith('/repos/') || url.startsWith('/repositories/');
    const authorization = request.headers.authorization;
    const anonymous = publicRepository && authorization === undefined;
    if (api && authorization !== `Bearer ${TOKEN}` && !anonymous) {
      response.writeHead(401).end();
    } else if (route === undefined) {
      response.writeHead(404).end();
    } else {
      const reply = route();
      response.writeHead(reply.status, reply.headers).end(reply.body);
    }
  });
}

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  feed = serve('feed');
  files = serve('files');
  base = await listen(feed);
  filesBase = await listen(files);
  for (const version of ['1.1.0-canary.1', '1.1.0', '1.2.0-canary.1']) {
    tarballs.set(version, await makeTarball(version));
  }
});

afterAll(async () => {
  await new Promise((resolve) => feed.close(resolve));
  await new Promise((resolve) => files.close(resolve));
});

beforeEach(async () => {
  routes.clear();
  requests.length = 0;
  publicRepository = false;
  root = await mkdtemp(path.join(os.tmpdir(), 'motoservice-updater-'));
  dataDir = path.join(root, 'data');
  versionsDir = path.join(root, 'versions');
  await mkdir(path.join(versionsDir, '1.0.0'), { recursive: true });
  await mkdir(dataDir);
  await writeFile(path.join(dataDir, 'feed-token'), `${TOKEN}\n`);
  await writeFile(
    path.join(dataDir, 'state.json'),
    JSON.stringify({ current: '1.0.0', previous: '0.9.0', failed: [] }),
  );
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('checkForUpdate', () => {
  it('stages a newer canary, asks the launcher for it and restarts into it', async () => {
    publish('canary', manifest('canary', '1.1.0-canary.1'));

    const { result, logs, restarts } = await check();

    expect(result).toEqual({ outcome: 'staged', version: '1.1.0-canary.1', restarting: true });
    expect(await versions()).toEqual(['1.0.0', '1.1.0-canary.1']);
    expect((await readdir(path.join(versionsDir, '1.1.0-canary.1'))).sort()).toEqual([
      'bundle.json',
      'node',
      'server',
      'web',
    ]);
    expect(await pending()).toEqual({ version: '1.1.0-canary.1', by: 'updater' });
    expect(restarts).toBe(1);
    expect(logs).toEqual([
      'Downloading 1.1.0-canary.1',
      '1.1.0-canary.1 is ready; restarting into it',
    ]);
  });

  it('sends the feed token to the feed only, never to the host it redirects to', async () => {
    publish('canary', manifest('canary', '1.1.0-canary.1'));

    await check();

    const toFeed = requests.filter(({ server }) => server === 'feed');
    const elsewhere = requests.filter(({ server }) => server === 'files');
    expect(toFeed.length).toBeGreaterThan(0);
    expect(toFeed.every(({ authorization }) => authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(elsewhere.map(({ path: url }) => url)).toEqual([
      '/files/canary.json',
      '/files/1.1.0-canary.1.tar.gz',
    ]);
    expect(elsewhere.every(({ authorization }) => authorization === undefined)).toBe(true);
  });

  it('follows a redirect that stays on the feed with the token, as GitHub answers for a moved repository', async () => {
    publish('canary', manifest('canary', '1.1.0-canary.1'));
    const release = routes.get('/repos/test/releases/tags/channel-canary');
    if (release === undefined) throw new Error('fixture missing');
    routes.set('/repositories/7/releases/tags/channel-canary', release);
    routes.set('/repos/test/releases/tags/channel-canary', () => ({
      status: 301,
      headers: { location: `${base}/repositories/7/releases/tags/channel-canary` },
    }));

    expect((await check()).result.outcome).toBe('staged');
    expect(requests).toContainEqual({
      server: 'feed',
      path: '/repositories/7/releases/tags/channel-canary',
      authorization: `Bearer ${TOKEN}`,
    });
  });

  it('refuses a manifest redirected to plain HTTP on another machine', async () => {
    routes.set('/repos/test/releases/tags/channel-canary', () => ({
      status: 302,
      headers: { location: 'http://example.invalid/channel-canary' },
    }));

    const { result, logs } = await check();

    expect(result).toEqual({ outcome: 'up-to-date' });
    expect(logs).toEqual([
      'warning: Could not read the canary manifest: http://example.invalid is neither HTTPS nor this machine',
    ]);
  });

  it('gives up on a feed that keeps redirecting', async () => {
    routes.set('/repos/test/releases/tags/channel-canary', () => ({
      status: 302,
      headers: { location: '/repos/test/releases/tags/channel-canary' },
    }));

    const { logs } = await check();

    expect(logs).toEqual(['warning: Could not read the canary manifest: more than 5 redirects']);
  });

  it('on the stable channel, stages an update for the next restart and fetches it once', async () => {
    publish('stable', manifest('stable', '1.1.0'));

    const first = await check({ channel: 'stable' });
    const second = await check({ channel: 'stable' });

    expect(first.result).toEqual({ outcome: 'staged', version: '1.1.0', restarting: false });
    expect(first.restarts).toBe(0);
    expect(first.logs).toContain('1.1.0 is ready and starts at the next restart');
    expect(second.result).toEqual({ outcome: 'waiting', version: '1.1.0', restarting: false });
    expect(await pending()).toEqual({ version: '1.1.0', by: 'updater' });
    expect(requests.filter(({ path: url }) => url === '/files/1.1.0.tar.gz')).toHaveLength(1);
  });

  it('withdraws a request it left for the next restart once the rollout is paused', async () => {
    publish('stable', manifest('stable', '1.1.0'));
    expect((await check({ channel: 'stable' })).result.outcome).toBe('staged');

    publish('stable', manifest('stable', '1.1.0', { paused: true }));
    const { result, logs } = await check({ channel: 'stable' });

    expect(result).toEqual({ outcome: 'up-to-date' });
    expect(logs).toEqual([
      'Not updating to 1.1.0: its rollout is paused',
      'Withdrew the update to 1.1.0: no channel offers it to this server now',
    ]);
    expect(await pending()).toBeUndefined();
  });

  it('keeps a request it left when a channel cannot be read', async () => {
    publish('stable', manifest('stable', '1.1.0'));
    expect((await check({ channel: 'stable' })).result.outcome).toBe('staged');

    await writeFile(path.join(dataDir, 'feed-token'), 'revoked\n');
    await check({ channel: 'stable' });

    expect(await pending()).toEqual({ version: '1.1.0', by: 'updater' });
  });

  it('withdraws a request for a version that failed here, and removes it, though a channel cannot be read', async () => {
    publish('canary', manifest('canary', '1.1.0-canary.1'));
    expect((await check()).result.outcome).toBe('staged');
    // The launcher tried it and went back. No stable release exists, so that channel can't be read.
    await writeFile(
      path.join(dataDir, 'state.json'),
      JSON.stringify({ current: '1.0.0', previous: '0.9.0', failed: ['1.1.0-canary.1'] }),
    );

    const { result, logs } = await check();

    expect(result).toEqual({ outcome: 'up-to-date' });
    expect(logs).toEqual([
      'Removed versions no longer needed: 1.1.0-canary.1',
      'Not updating to 1.1.0-canary.1: it failed to start here before',
      'Withdrew the update to 1.1.0-canary.1: it failed to start here',
    ]);
    expect(await pending()).toBeUndefined();
    expect(await versions()).toEqual(['1.0.0']);
  });

  it('stages a newer release in the check that withdraws a request for one that failed here', async () => {
    publish('canary', manifest('canary', '1.1.0-canary.1'));
    await check();
    await writeFile(
      path.join(dataDir, 'state.json'),
      JSON.stringify({ current: '1.0.0', previous: '0.9.0', failed: ['1.1.0-canary.1'] }),
    );
    publish('canary', manifest('canary', '1.2.0-canary.1'));

    const { result, restarts } = await check();

    expect(result.outcome).toBe('staged');
    expect(restarts).toBe(1);
    expect(await pending()).toEqual({ version: '1.2.0-canary.1', by: 'updater' });
  });

  it('never withdraws a request install.sh made', async () => {
    await writeFile(path.join(dataDir, 'pending.json'), '{ "version": "1.1.0" }\n');
    publish('stable', manifest('stable', '1.1.0', { paused: true }));

    await check({ channel: 'stable' });

    expect(await pending()).toEqual({ version: '1.1.0' });
  });

  it('starts again from the manifests read now when manifests-seen.json is damaged', async () => {
    await writeFile(path.join(dataDir, 'manifests-seen.json'), '{"canary":');
    publish('canary', manifest('canary', '1.1.0-canary.1'));

    const { result, logs } = await check();

    expect(result.outcome).toBe('staged');
    expect(logs[0]).toBe(
      'warning: manifests-seen.json is damaged, so it starts again from the manifests read now',
    );
    expect(JSON.parse(await readFile(path.join(dataDir, 'manifests-seen.json'), 'utf8'))).toEqual({
      canary: signedAt,
    });
  });

  it('on the canary channel, restarts again into a staged update it is still waiting for', async () => {
    publish('canary', manifest('canary', '1.1.0-canary.1'));
    await check();

    const { result, logs, restarts } = await check();

    expect(result).toEqual({ outcome: 'waiting', version: '1.1.0-canary.1', restarting: true });
    expect(logs).toEqual(['1.1.0-canary.1 is staged but not started; restarting into it']);
    expect(restarts).toBe(1);
  });

  it('leaves everything alone while install.sh is upgrading the server', async () => {
    await mkdir(path.join(root, '.upgrade'));
    await mkdir(path.join(versionsDir, '0.1.0'));
    publish('canary', manifest('canary', '1.1.0-canary.1'));

    const { result, logs, restarts } = await check({ now: () => Date.now() + 2 * DAY_MS });

    expect(result).toEqual({ outcome: 'installing' });
    expect(logs).toEqual([
      'warning: install.sh is upgrading this server, or left an upgrade unfinished: updates wait for it. If no install.sh runs, run it again to finish',
    ]);
    expect(restarts).toBe(0);
    expect(await versions()).toEqual(['0.1.0', '1.0.0']);
    expect(requests).toEqual([]);
  });

  it('leaves pending.json to install.sh when it starts during a download', async () => {
    const release = manifest('canary', '1.1.0-canary.1');
    const named = release.platforms[PLATFORM];
    const bytes = tarballs.get('1.1.0-canary.1');
    if (named === undefined || bytes === undefined) throw new Error('fixture missing');
    publish('canary', release);
    routes.set('/files/1.1.0-canary.1.tar.gz', () => {
      // install.sh asks for its own version while the tarball downloads.
      writeFileSync(path.join(dataDir, 'pending.json'), '{ "version": "1.0.9" }\n');
      return { status: 200, body: bytes };
    });

    const { result, restarts } = await check();

    expect(result).toEqual({ outcome: 'installing' });
    expect(restarts).toBe(0);
    expect(await pending()).toEqual({ version: '1.0.9' });
  });

  it('keeps a staged request until the newer release that replaces it is staged', async () => {
    publish('stable', manifest('stable', '1.1.0'));
    expect((await check({ channel: 'stable' })).result.outcome).toBe('staged');

    const newer = manifest('stable', '1.2.0-canary.1');
    const tampered = Buffer.from(tarballs.get('1.2.0-canary.1') ?? []);
    tampered[100] = (tampered[100] ?? 0) ^ 0xff;
    offer('1.2.0-canary.1', tampered);
    publish('stable', newer);
    const { result } = await check({ channel: 'stable' });

    expect(result).toEqual({ outcome: 'failed', version: '1.2.0-canary.1' });
    expect(await pending()).toEqual({ version: '1.1.0', by: 'updater' });
  });

  it('keeps a staged request while the channel has no release for a moment', async () => {
    publish('stable', manifest('stable', '1.1.0'));
    expect((await check({ channel: 'stable' })).result.outcome).toBe('staged');

    routes.delete('/repos/test/releases/tags/channel-stable');
    expect((await check({ channel: 'stable' })).result).toEqual({ outcome: 'up-to-date' });

    expect(await pending()).toEqual({ version: '1.1.0', by: 'updater' });
  });

  it('waits while install.sh puts a version in place', async () => {
    await mkdir(path.join(root, '.staging.Xk3j9a'));
    publish('canary', manifest('canary', '1.1.0-canary.1'));

    expect((await check()).result).toEqual({ outcome: 'installing' });
    expect(requests).toEqual([]);
  });

  it('refuses a download redirected to plain HTTP on another machine', async () => {
    publish('canary', manifest('canary', '1.1.0-canary.1'));
    routes.set('/files/1.1.0-canary.1.tar.gz', () => ({
      status: 302,
      headers: { location: 'http://example.invalid/release.tar.gz' },
    }));

    const { result, logs } = await check();

    expect(result).toEqual({ outcome: 'failed', version: '1.1.0-canary.1' });
    expect(logs).toContain(
      'warning: Could not stage 1.1.0-canary.1: http://example.invalid is neither HTTPS nor this machine',
    );
  });

  it('takes the newest of the canary and stable releases on the canary channel', async () => {
    publish('canary', manifest('canary', '1.1.0-canary.1'));
    publish('stable', manifest('stable', '1.1.0'));

    expect((await check()).result).toEqual({
      outcome: 'staged',
      version: '1.1.0',
      restarting: true,
    });
  });

  it('refuses a manifest changed after it was signed', async () => {
    const text = signManifest(
      manifest('canary', '1.1.0-canary.1'),
      'canary-1',
      canaryPair.privateKey,
    );
    publish('canary', text.replace('1.1.0-canary.1', '1.2.0-canary.1'));

    const { result, logs, restarts } = await check();

    expect(result).toEqual({ outcome: 'up-to-date' });
    expect(logs).toEqual([
      'warning: Refused the canary manifest: no canary key it trusts signed it',
    ]);
    expect(restarts).toBe(0);
    expect(await versions()).toEqual(['1.0.0']);
    expect(await pending()).toBeUndefined();
  });

  it('refuses a manifest signed by a key it does not trust', async () => {
    publish('canary', manifest('canary', '1.1.0-canary.1'), stablePair.privateKey);

    const { result, logs } = await check();

    expect(result).toEqual({ outcome: 'up-to-date' });
    expect(logs).toEqual([
      'warning: Refused the canary manifest: no canary key it trusts signed it',
    ]);
  });

  it('refuses a tarball that is not the one the manifest names', async () => {
    const release = manifest('canary', '1.1.0-canary.1');
    const tampered = Buffer.from(tarballs.get('1.1.0-canary.1') ?? []);
    tampered[100] = (tampered[100] ?? 0) ^ 0xff;
    offer('1.1.0-canary.1', tampered);
    publish('canary', release);

    const { result, logs, restarts } = await check();

    expect(result).toEqual({ outcome: 'failed', version: '1.1.0-canary.1' });
    expect(logs).toContain(
      'warning: Could not stage 1.1.0-canary.1: its SHA-256 is not the one the manifest names',
    );
    expect(restarts).toBe(0);
    expect(await versions()).toEqual(['1.0.0']);
    expect(await pending()).toBeUndefined();
  });

  it('stops a download larger than the manifest says', async () => {
    const release = manifest('canary', '1.1.0-canary.1');
    const named = release.platforms[PLATFORM];
    if (named === undefined) throw new Error('fixture missing');
    publish('canary', { ...release, platforms: { [PLATFORM]: { ...named, size: 100 } } });

    const { result, logs } = await check();

    expect(result).toEqual({ outcome: 'failed', version: '1.1.0-canary.1' });
    expect(logs).toContain(
      'warning: Could not stage 1.1.0-canary.1: it is larger than the 100 bytes the manifest names',
    );
    expect(await versions()).toEqual(['1.0.0']);
  });

  it.each([
    ['failed to start here before', {}, ['1.1.0-canary.1'], 'it failed to start here before'],
    ['is paused', { paused: true }, [], 'its rollout is paused'],
    [
      'is rolled out to no server yet',
      { rolloutPercent: 0 },
      [],
      'its rollout does not include this server yet',
    ],
    [
      'needs a newer version first',
      { minimumVersion: '1.0.5' },
      [],
      'it needs 1.0.5 or later first',
    ],
    ['has no build for this platform', { platforms: {} }, [], 'it has no linux-x64 build'],
  ] as const)('takes no version that %s', async (_, changes, failed, reason) => {
    await writeFile(path.join(dataDir, 'state.json'), JSON.stringify({ current: '1.0.0', failed }));
    publish('canary', manifest('canary', '1.1.0-canary.1', changes));

    const { result, logs, restarts } = await check();

    expect(result).toEqual({ outcome: 'up-to-date' });
    expect(logs).toEqual([`Not updating to 1.1.0-canary.1: ${reason}`]);
    expect(restarts).toBe(0);
  });

  it('leaves the version install.sh --downgrade went back from, and older ones, alone', async () => {
    await writeFile(path.join(dataDir, 'downgraded-from'), '1.1.0-canary.1\n');
    publish('canary', manifest('canary', '1.1.0-canary.1'));

    const left = await check();

    expect(left.result).toEqual({ outcome: 'up-to-date' });
    expect(left.logs).toEqual([
      'Not updating to 1.1.0-canary.1: install.sh --downgrade went back from 1.1.0-canary.1',
    ]);

    publish('canary', manifest('canary', '1.2.0-canary.1'));

    expect((await check()).result).toEqual({
      outcome: 'staged',
      version: '1.2.0-canary.1',
      restarting: true,
    });
  });

  it('refuses a manifest signed before one it has seen, so a stale copy cannot lift a pause', async () => {
    const before = manifest('canary', '1.1.0-canary.1');
    publish('canary', manifest('canary', '1.1.0-canary.1', { paused: true }));
    expect((await check()).logs).toEqual(['Not updating to 1.1.0-canary.1: its rollout is paused']);

    publish('canary', before);
    const { result, logs } = await check();

    expect(result).toEqual({ outcome: 'up-to-date' });
    expect(logs).toEqual([
      `warning: Refused the canary manifest: it was signed before one seen already, at ${new Date(signedAt).toISOString()}`,
    ]);
    expect(JSON.parse(await readFile(path.join(dataDir, 'manifests-seen.json'), 'utf8'))).toEqual({
      canary: signedAt,
    });
  });

  it('reads a state.json the launcher accepts, with previous and failed null', async () => {
    await writeFile(
      path.join(dataDir, 'state.json'),
      JSON.stringify({ current: '1.0.0', previous: null, failed: null }),
    );
    publish('canary', manifest('canary', '1.1.0-canary.1'));

    expect((await check()).result.outcome).toBe('staged');
  });

  it('takes no version older than the one running, and says nothing about it', async () => {
    publish('canary', manifest('canary', '1.1.0-canary.1'));

    const { result, logs } = await check({ version: '1.1.0' });

    expect(result).toEqual({ outcome: 'up-to-date' });
    expect(logs).toEqual([]);
  });

  it('reads a public repository without a token when the server has none', async () => {
    publicRepository = true;
    await rm(path.join(dataDir, 'feed-token'));
    publish('canary', manifest('canary', '1.1.0-canary.1'));

    const { result, logs } = await check();

    expect(result).toEqual({ outcome: 'staged', version: '1.1.0-canary.1', restarting: true });
    expect(logs).toEqual([
      'Downloading 1.1.0-canary.1',
      '1.1.0-canary.1 is ready; restarting into it',
    ]);
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every(({ authorization }) => authorization === undefined)).toBe(true);
    expect(await pending()).toEqual({ version: '1.1.0-canary.1', by: 'updater' });
  });

  it('says when a repository read without a token is missing or private, which GitHub answers with 404', async () => {
    publicRepository = true;
    await rm(path.join(dataDir, 'feed-token'));
    routes.set('/repos/test', () => ({ status: 404 }));

    const { result, logs } = await check({
      keys: KEYS.filter(({ channel }) => channel === 'canary'),
    });

    expect(result).toEqual({ outcome: 'up-to-date' });
    expect(logs).toEqual([
      'warning: Could not read the canary manifest: /repos/test is missing, or private and needs a feed token (HTTP 404)',
    ]);
  });

  it('says until when the feed has used up its rate limit', async () => {
    publicRepository = true;
    await rm(path.join(dataDir, 'feed-token'));
    routes.set('/repos/test/releases/tags/channel-canary', () => ({
      status: 403,
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1767000000' },
    }));

    const { result, logs } = await check({
      keys: KEYS.filter(({ channel }) => channel === 'canary'),
    });

    expect(result).toEqual({ outcome: 'up-to-date' });
    expect(logs).toEqual([
      `warning: Could not read the canary manifest: the feed's rate limit is used up until ${new Date(1_767_000_000_000).toISOString()} (HTTP 403)`,
    ]);
  });

  it('says when the feed token cannot see the repository, which GitHub answers with 404', async () => {
    routes.set('/repos/test', () => ({ status: 404 }));

    const { result, logs } = await check({
      keys: KEYS.filter(({ channel }) => channel === 'canary'),
    });

    expect(result).toEqual({ outcome: 'up-to-date' });
    expect(logs).toEqual([
      "warning: Could not read the canary manifest: the feed token can't see /repos/test (HTTP 404)",
    ]);
  });

  it('says when a channel release has no manifest', async () => {
    publish('canary', manifest('canary', '1.1.0-canary.1'));
    routes.set('/repos/test/releases/tags/channel-canary', () => json({ assets: [] }));

    const { result, logs } = await check({
      keys: KEYS.filter(({ channel }) => channel === 'canary'),
    });

    expect(result).toEqual({ outcome: 'up-to-date' });
    expect(logs).toEqual([
      'warning: Could not read the canary manifest: the canary release has no canary.json',
    ]);
  });

  it('is up to date while a channel has no release, and asks only for channels it has keys for', async () => {
    const { result, logs } = await check({
      keys: KEYS.filter(({ channel }) => channel === 'canary'),
    });

    expect(result).toEqual({ outcome: 'up-to-date' });
    expect(logs).toEqual([]);
    expect(requests.map(({ path: url }) => url)).toEqual([
      '/repos/test/releases/tags/channel-canary',
      '/repos/test',
    ]);
  });

  it('says when the feed refuses the token', async () => {
    await writeFile(path.join(dataDir, 'feed-token'), 'revoked\n');

    const { result, logs } = await check({
      keys: KEYS.filter(({ channel }) => channel === 'canary'),
    });

    expect(result).toEqual({ outcome: 'up-to-date' });
    expect(logs).toEqual([
      'warning: Could not read the canary manifest: the feed refused the token (HTTP 401)',
    ]);
  });

  it('removes older and failed versions, keeping the previous one and newer ones', async () => {
    for (const name of ['0.8.0', '0.9.0', '1.0.5-canary.1', '2.0.0', '.staging-1.0.9-x', 'notes']) {
      await mkdir(path.join(versionsDir, name));
    }
    await writeFile(
      path.join(dataDir, 'state.json'),
      JSON.stringify({ current: '1.0.0', previous: '0.9.0', failed: ['1.0.5-canary.1'] }),
    );

    const { logs } = await check({ now: () => Date.now() + 2 * DAY_MS });

    expect(await versions()).toEqual(['0.9.0', '1.0.0', '2.0.0', 'notes']);
    expect(logs).toEqual(['Removed versions no longer needed: 0.8.0, 1.0.5-canary.1']);
  });

  it('keeps an older version that changed in the last day, which install.sh may go back to', async () => {
    await mkdir(path.join(versionsDir, '0.8.0'));
    await mkdir(path.join(versionsDir, '1.0.5-canary.1'));
    await writeFile(
      path.join(dataDir, 'state.json'),
      JSON.stringify({ current: '1.0.0', failed: ['1.0.5-canary.1'] }),
    );

    const { logs } = await check({ now: () => Date.now() + DAY_MS / 2 });

    expect(await versions()).toEqual(['0.8.0', '1.0.0']);
    expect(logs).toEqual(['Removed versions no longer needed: 1.0.5-canary.1']);
  });

  it('replaces a folder of the same version that an earlier update left', async () => {
    await mkdir(path.join(versionsDir, '1.1.0-canary.1', 'stale'), { recursive: true });
    publish('canary', manifest('canary', '1.1.0-canary.1'));

    expect((await check()).result.outcome).toBe('staged');
    expect((await readdir(path.join(versionsDir, '1.1.0-canary.1'))).sort()).toEqual([
      'bundle.json',
      'node',
      'server',
      'web',
    ]);
    expect(await versions()).toEqual(['1.0.0', '1.1.0-canary.1']);
  });
});

describe('startUpdater', () => {
  it(
    'checks soon after the start, then again after each interval',
    { timeout: 30_000 },
    async () => {
      const run: Run = { logs: [], restarts: 0 };
      const updater = startUpdater({
        ...options(run),
        firstCheckAfterMs: 0,
        checkEveryMs: 10,
      });

      const checks = () =>
        requests.filter(({ path: url }) => url === '/repos/test/releases/tags/channel-canary');
      // However slow the machine, the second check comes 10 ms after the first has ended: waited
      // for, rather than for a fixed time, which a slow first check may use up (#96). The deadline
      // is within the test's timeout, so that a missing check fails at the assertion below, and the
      // updater is stopped whatever happens, so that it checks no more during the next test.
      const deadline = Date.now() + 10_000;
      try {
        while (checks().length < 2 && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      } finally {
        await updater.stop();
      }

      expect(checks().length).toBeGreaterThan(1);
      expect(run.logs).toEqual([]);
    },
  );

  it('stops once the check under way has ended, so that nothing writes after it', async () => {
    publish('canary', manifest('canary', '1.1.0-canary.1'));
    const run: Run = { logs: [], restarts: 0 };
    const updater = startUpdater({ ...options(run), firstCheckAfterMs: 0, checkEveryMs: DAY_MS });
    // The check is under way once the feed hears from it.
    while (requests.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));

    await updater.stop();

    // Staged, written and asked for: everything a check does came before the stop.
    expect(run.restarts).toBe(1);
    expect(await pending()).toEqual({ version: '1.1.0-canary.1', by: 'updater' });
  });

  it('starts no check once stopped, so that nothing writes after the stop', async () => {
    publish('canary', manifest('canary', '1.1.0-canary.1'));
    const run: Run = { logs: [], restarts: 0 };
    const updater = startUpdater({
      ...options(run),
      firstCheckAfterMs: DAY_MS,
      checkEveryMs: DAY_MS,
    });

    await updater.stop();

    await expect(updater.check()).rejects.toThrow('The updater is stopped');
    expect(requests).toEqual([]);
    expect(run.restarts).toBe(0);
  });

  it('lets a check asked for while stopping join the one under way, and start none', async () => {
    publish('canary', manifest('canary', '1.1.0-canary.1'));
    const run: Run = { logs: [], restarts: 0 };
    const updater = startUpdater({ ...options(run), firstCheckAfterMs: 0, checkEveryMs: DAY_MS });
    while (requests.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));

    const stopping = updater.stop();
    const joined = updater.check();
    await stopping;

    expect(await joined).toEqual({
      outcome: 'staged',
      version: '1.1.0-canary.1',
      restarting: true,
    });
    expect(run.restarts).toBe(1);
  });

  it('says when a check fails, and checks again later', async () => {
    await rm(path.join(dataDir, 'feed-token'));
    await mkdir(path.join(dataDir, 'feed-token'));
    const run: Run = { logs: [], restarts: 0 };
    const updater = startUpdater({
      ...options(run),
      firstCheckAfterMs: 0,
      checkEveryMs: 10,
    });

    await new Promise((resolve) => setTimeout(resolve, 200));
    await updater.stop();

    expect(run.logs.length).toBeGreaterThan(1);
    expect(run.logs.every((line) => line.startsWith('warning: The update check failed: '))).toBe(
      true,
    );
  });
});
