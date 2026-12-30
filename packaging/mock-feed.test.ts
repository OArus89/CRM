import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockFeed, type MockFeed } from './mock-feed.ts';

const TOKEN = 'ci-feed-token';
let dir: string;
let feed: MockFeed;
const withToken = { headers: { authorization: `Bearer ${TOKEN}` }, redirect: 'manual' } as const;

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-feed-'));
  await writeFile(path.join(dir, 'canary.json'), '{"signed":"…"}');
  await writeFile(path.join(dir, 'motoservice-1.2.0-linux-x64.tar.gz'), 'tarball');
  feed = await startMockFeed({ port: 0, dir, token: TOKEN });
});

afterAll(async () => {
  await feed.close();
  await rm(dir, { recursive: true, force: true });
});

describe('the mock feed', () => {
  it('lists a channel manifest as an asset of its release, as GitHub does', async () => {
    const response = await fetch(`${feed.url}/releases/tags/channel-canary`, withToken);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      tag_name: 'channel-canary',
      assets: [{ name: 'canary.json', url: `${feed.url}/releases/assets/canary.json` }],
    });
  });

  it('has no release for a channel without a manifest', async () => {
    expect((await fetch(`${feed.url}/releases/tags/channel-stable`, withToken)).status).toBe(404);
  });

  it('wants the token for the API, and not for the file host it redirects to', async () => {
    const asset = `${feed.url}/releases/assets/motoservice-1.2.0-linux-x64.tar.gz`;
    expect((await fetch(asset, { redirect: 'manual' })).status).toBe(401);

    const redirect = await fetch(asset, withToken);
    expect(redirect.status).toBe(302);
    const file = await fetch(new URL(redirect.headers.get('location') ?? '', asset));
    expect(await file.text()).toBe('tarball');
  });

  it('serves nothing outside its folder', async () => {
    const response = await fetch(`${feed.url}/releases/assets/..%2Fsecret`, withToken);
    expect(response.status).toBe(404);
  });
});
