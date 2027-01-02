import { describe, expect, it, vi } from 'vitest';
import {
  commandText,
  githubRelease,
  HttpError,
  mayPass,
  PublishError,
  publishManifest,
  type ReleaseAssets,
  type Retries,
} from './publish-manifest.ts';

/**
 * What can go wrong with one call: `fails` does nothing, `lost` does it but loses the answer,
 * `partial` (uploads only) leaves an unfinished asset, `stale` (listings only) leaves out the newest
 * asset, as a listing that lags behind a write does, `throttled` is a rate limit that asks for 45
 * seconds, `flooded` one that asks for ten minutes, and `refused` is an error no retry changes.
 * `null` lets the call through.
 */
type Fault = 'fails' | 'lost' | 'partial' | 'stale' | 'throttled' | 'flooded' | 'refused' | null;
type Operation = 'list' | 'upload' | 'remove' | 'rename';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const NEW = '{"signed":"new"}';
const OLD = '{"signed":"old"}';
const NO_PAUSES: Retries = { pauses: [0, 0], sleep: async () => {} };

/** A release in memory, whose calls fail as FAULTS says, in order, per operation. */
function fakeRelease(initial: Readonly<Record<string, string>>) {
  const assets = new Map<number, { name: string; body: string }>();
  let lastId = 0;
  for (const [name, body] of Object.entries(initial)) assets.set(++lastId, { name, body });
  const faults: Record<Operation, Fault[]> = { list: [], upload: [], remove: [], rename: [] };
  const calls: Operation[] = [];
  /** The release as `name=body` after each change, for what it held in between. */
  const history: string[][] = [];

  const state = () =>
    [...assets.values()]
      .map(({ name, body }) => `${name}=${body}`)
      .sort((a, b) => (a < b ? -1 : 1));

  function run<T>(operation: Operation, effect: (fault: Fault) => T): Promise<T> {
    calls.push(operation);
    const fault = faults[operation].shift() ?? null;
    if (fault === 'fails') return Promise.reject(new HttpError(500, `${operation} failed`));
    if (fault === 'refused') return Promise.reject(new HttpError(403, `${operation} refused`));
    if (fault === 'throttled') {
      return Promise.reject(new HttpError(429, `${operation} throttled`, 45_000));
    }
    if (fault === 'flooded') {
      return Promise.reject(new HttpError(403, `${operation} flooded`, 600_000));
    }
    try {
      const result = effect(fault);
      if (operation !== 'list') history.push(state());
      if (fault === 'lost' || fault === 'partial') {
        return Promise.reject(new HttpError(502, `the answer to ${operation} was lost`));
      }
      return Promise.resolve(result);
    } catch (error) {
      return Promise.reject(error as Error);
    }
  }

  const taken = (name: string, except?: number) =>
    [...assets].some(([id, asset]) => id !== except && asset.name === name);

  const release: ReleaseAssets = {
    list: () =>
      run('list', (fault) =>
        [...assets]
          .filter(([id]) => fault !== 'stale' || id !== lastId)
          .map(([id, { name }]) => ({ id, name })),
      ),
    upload: (name, body) =>
      run('upload', (fault) => {
        if (taken(name)) throw new HttpError(422, `${name} already_exists`);
        const text = decoder.decode(body);
        assets.set(++lastId, { name, body: fault === 'partial' ? text.slice(0, 3) : text });
        return lastId;
      }),
    // As the GitHub adapter does: an asset already gone counts as removed.
    remove: (id) =>
      run('remove', () => {
        assets.delete(id);
      }),
    rename: (id, name) =>
      run('rename', () => {
        const asset = assets.get(id);
        if (asset === undefined) throw new HttpError(404, `no asset ${id}`);
        if (taken(name, id)) throw new HttpError(422, `${name} already_exists`);
        asset.name = name;
      }),
  };
  return { release, faults, calls, history, state };
}

const publish = (release: ReleaseAssets, retries: Retries) =>
  publishManifest(release, 'canary.json', encoder.encode(NEW), retries);

const count = (calls: readonly Operation[], operation: Operation) =>
  calls.filter((call) => call === operation).length;

describe('publishManifest', () => {
  it('publishes the first manifest of a release that has none', async () => {
    const fake = fakeRelease({});

    await publish(fake.release, NO_PAUSES);

    expect(fake.state()).toEqual([`canary.json=${NEW}`]);
  });

  it('replaces the manifest, and leaves the other assets as they are', async () => {
    const fake = fakeRelease({ 'canary.json': OLD, 'notes.txt': 'notes' });

    await publish(fake.release, NO_PAUSES);

    expect(fake.state()).toEqual([`canary.json=${NEW}`, 'notes.txt=notes']);
  });

  it('keeps the old manifest under its name until the new one is up whole', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    fake.faults.upload.push('fails', 'partial');

    await publish(fake.release, NO_PAUSES);

    expect(fake.state()).toEqual([`canary.json=${NEW}`]);
    const whole = fake.history.findIndex((held) => held.includes(`canary.json.next=${NEW}`));
    expect(whole).toBeGreaterThan(0);
    for (const held of fake.history.slice(0, whole + 1))
      expect(held).toContain(`canary.json=${OLD}`);
  });

  it('uploads again over a try whose answer was lost, and keeps one copy', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    fake.faults.upload.push('lost');

    await publish(fake.release, NO_PAUSES);

    expect(fake.state()).toEqual([`canary.json=${NEW}`]);
    expect(count(fake.calls, 'upload')).toBe(2);
  });

  it('renames each once, though the answers to both renames are lost', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    fake.faults.rename.push('lost', 'lost');

    await publish(fake.release, NO_PAUSES);

    expect(fake.state()).toEqual([`canary.json=${NEW}`]);
    expect(count(fake.calls, 'rename')).toBe(2);
  });

  it('retries a listing that fails, and a removal whose answer was lost', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    fake.faults.list.push('fails', null, 'fails');
    fake.faults.remove.push('lost');

    await publish(fake.release, NO_PAUSES);

    expect(fake.state()).toEqual([`canary.json=${NEW}`]);
  });

  it('puts the previous manifest back when the new one cannot take its name', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    fake.faults.rename.push(null, 'fails', 'fails', 'fails');

    const failure = await publish(fake.release, NO_PAUSES).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PublishError);
    expect((failure as Error).message).toContain('rename failed');
    expect((failure as Error).message).toContain('rename canary.json.prev back to canary.json');
    expect(fake.state()).toEqual([`canary.json.next=${NEW}`, `canary.json=${OLD}`].sort());
  });

  it('puts the previous manifest back when its own step aside goes through unanswered, last', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    // The third and last try renames the old one, but its answer is lost.
    fake.faults.rename.push('fails', 'fails', 'lost');

    await expect(publish(fake.release, NO_PAUSES)).rejects.toThrow('the answer to rename was lost');

    expect(fake.state()).toEqual([`canary.json.next=${NEW}`, `canary.json=${OLD}`].sort());
  });

  it('succeeds when its last rename goes through unanswered on the last try', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    fake.faults.rename.push(null, 'fails', 'fails', 'lost');

    await publish(fake.release, NO_PAUSES);

    expect(fake.state()).toEqual([`canary.json=${NEW}`]);
  });

  it('says how to mend the release when the previous manifest cannot be put back either', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    fake.faults.rename.push(null, 'fails', 'fails', 'fails', 'fails', 'fails', 'fails');

    const failure = await publish(fake.release, NO_PAUSES).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PublishError);
    expect((failure as Error).message).toContain(
      'rename canary.json.prev back to canary.json on it, or run the workflow again',
    );
    expect(fake.state()).toEqual([`canary.json.next=${NEW}`, `canary.json.prev=${OLD}`]);
  });

  it('waits longer while the channel may have no manifest', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    fake.faults.rename.push(null, 'fails', 'fails', 'fails');
    const sleep = vi.fn(async () => {});

    await publish(fake.release, { pauses: [10], urgentPauses: [5, 20, 60], sleep });

    expect(fake.state()).toEqual([`canary.json=${NEW}`]);
    expect(sleep.mock.calls).toEqual([[5], [20], [60]]);
  });

  it('keeps trying as long to put the previous manifest back', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    // Each try of the swap fails to step the old one aside. The listings: putting back, uploading,
    // the swap's four, then the first three of putting the old one back, which fail.
    fake.faults.rename.push('fails', 'fails', 'fails', 'fails');
    fake.faults.list.push(null, null, null, null, null, null, 'fails', 'fails', 'fails');
    const sleep = vi.fn(async () => {});

    await expect(
      publish(fake.release, { pauses: [10], urgentPauses: [5, 20, 60], sleep }),
    ).rejects.toThrow('rename canary.json.prev back to canary.json');

    expect(sleep.mock.calls).toEqual([[5], [20], [60], [5], [20], [60]]);
    expect(fake.state()).toEqual([`canary.json.next=${NEW}`, `canary.json=${OLD}`].sort());
  });

  it('gives up after its last pause, and leaves the old manifest as it was', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    fake.faults.upload.push('fails', 'fails', 'fails');
    const sleep = vi.fn(async () => {});
    const log = vi.fn();

    await expect(publish(fake.release, { pauses: [10, 30], sleep, log })).rejects.toThrow(
      'upload failed',
    );

    expect(sleep.mock.calls).toEqual([[10], [30]]);
    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('uploading canary.json.next'));
    expect(count(fake.calls, 'upload')).toBe(3);
    expect(fake.state()).toEqual([`canary.json=${OLD}`]);
  });

  it('waits as long as a rate limit asks, up to a minute', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    fake.faults.upload.push('throttled', 'flooded');
    const sleep = vi.fn(async () => {});

    await publish(fake.release, { pauses: [10, 30], sleep });

    expect(sleep.mock.calls).toEqual([[45_000], [60_000]]);
    expect(fake.state()).toEqual([`canary.json=${NEW}`]);
  });

  it('retries while the new manifest is not listed yet', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    // The listings: putting back, uploading, then the swap's first, which lags behind the upload.
    fake.faults.list.push(null, null, 'stale');

    await publish(fake.release, NO_PAUSES);

    expect(fake.state()).toEqual([`canary.json=${NEW}`]);
  });

  it('stops at once on an error that no retry changes', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    fake.faults.upload.push('refused');

    await expect(publish(fake.release, NO_PAUSES)).rejects.toThrow('upload refused');

    expect(count(fake.calls, 'upload')).toBe(1);
    expect(fake.state()).toEqual([`canary.json=${OLD}`]);
  });

  it('clears what a stopped run left beside the manifest', async () => {
    const fake = fakeRelease({
      'canary.json': OLD,
      'canary.json.next': 'half',
      'canary.json.prev': 'older',
    });

    await publish(fake.release, NO_PAUSES);

    expect(fake.state()).toEqual([`canary.json=${NEW}`]);
  });

  it("gives a stopped run's previous manifest its name back before anything else", async () => {
    // A run stopped between the renames: no canary.json.
    const fake = fakeRelease({ 'canary.json.prev': OLD, 'canary.json.next': 'stale' });
    fake.faults.upload.push('refused');

    await expect(publish(fake.release, NO_PAUSES)).rejects.toThrow('upload refused');

    expect(fake.state()).toEqual([`canary.json=${OLD}`]);
  });

  it('says how to mend the release when it cannot mend what a stopped run left', async () => {
    const fake = fakeRelease({ 'canary.json.prev': OLD, 'canary.json.next': 'stale' });
    fake.faults.rename.push('fails', 'fails', 'fails');

    const failure = await publish(fake.release, NO_PAUSES).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PublishError);
    expect((failure as Error).message).toContain('rename canary.json.prev back to canary.json');
    expect(count(fake.calls, 'upload')).toBe(0);
  });

  it('publishes over what a run stopping between the renames left', async () => {
    const fake = fakeRelease({ 'canary.json.prev': OLD, 'canary.json.next': 'stale' });

    await publish(fake.release, NO_PAUSES);

    expect(fake.state()).toEqual([`canary.json=${NEW}`]);
  });

  it('succeeds with a warning when the previous manifest cannot be removed', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    fake.faults.remove.push('fails', 'fails', 'fails');
    const warn = vi.fn();

    await publish(fake.release, { ...NO_PAUSES, warn });

    expect(fake.state()).toEqual([`canary.json.prev=${OLD}`, `canary.json=${NEW}`].sort());
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('canary.json.prev stays'));
  });

  it('succeeds with a warning when the release cannot be checked afterwards', async () => {
    const fake = fakeRelease({ 'canary.json': OLD });
    // The listings: putting back, uploading, the renames and the clean-up pass; the check fails.
    fake.faults.list.push(null, null, null, null, 'fails', 'fails', 'fails');
    const warn = vi.fn();

    await publish(fake.release, { ...NO_PAUSES, warn });

    expect(fake.state()).toEqual([`canary.json=${NEW}`]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("couldn't be checked"));
  });
});

describe('mayPass', () => {
  it('is true of no answer, a timeout, a server error and a rate limit', () => {
    expect(mayPass(new TypeError('fetch failed'))).toBe(true);
    expect(mayPass(new DOMException('The operation timed out.', 'TimeoutError'))).toBe(true);
    expect(mayPass(new HttpError(502, 'bad gateway'))).toBe(true);
    expect(mayPass(new HttpError(408, 'request timeout'))).toBe(true);
    expect(mayPass(new HttpError(429, 'slow down'))).toBe(true);
    expect(mayPass(new HttpError(403, 'secondary rate limit', 60_000))).toBe(true);
  });

  it('is false of other refusals, and of what publishing found', () => {
    expect(mayPass(new HttpError(403, 'forbidden'))).toBe(false);
    expect(mayPass(new HttpError(422, 'already_exists'))).toBe(false);
    expect(mayPass(new PublishError('gone'))).toBe(false);
  });
});

describe('commandText', () => {
  it('keeps a message on the one line a workflow command reads', () => {
    expect(commandText('100% failed\r\nHTTP 500')).toBe('100%25 failed%0D%0AHTTP 500');
  });
});

describe('githubRelease', () => {
  type Sent = { method: string; url: string; body?: string; headers: Record<string, string> };

  function fakeGitHub(answers: (sent: Sent) => Response) {
    const sent: Sent[] = [];
    const fetch = (url: string, init: RequestInit) => {
      const { body } = init;
      const request: Sent = {
        method: init.method ?? 'GET',
        url,
        headers: init.headers as Record<string, string>,
        ...(typeof body === 'string' ? { body } : {}),
        ...(body instanceof Uint8Array ? { body: decoder.decode(body) } : {}),
      };
      sent.push(request);
      return Promise.resolve(answers(request));
    };
    return { sent, fetch };
  }

  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  const TOKEN = 'token-never-shown';

  const releaseOn = (github: ReturnType<typeof fakeGitHub>) =>
    githubRelease({ repository: 'o/r', tag: 'channel-canary', token: TOKEN, fetch: github.fetch });

  it('finds the release by its tag once, then lists, uploads, renames and removes by ID', async () => {
    const github = fakeGitHub(({ method, url }) => {
      if (url.endsWith('/releases/tags/channel-canary')) {
        return json({
          id: 7,
          upload_url: 'https://uploads.github.com/repos/o/r/releases/7/assets{?name,label}',
        });
      }
      if (method === 'GET') return json([{ id: 9, name: 'canary.json', state: 'uploaded' }]);
      if (method === 'POST') return json({ id: 11, name: 'canary.json.next' }, 201);
      return method === 'DELETE' ? new Response(null, { status: 204 }) : json({ id: 11 });
    });
    const release = releaseOn(github);

    expect(await release.list()).toEqual([{ id: 9, name: 'canary.json' }]);
    expect(await release.upload('canary.json.next', encoder.encode(NEW))).toBe(11);
    await release.rename(11, 'canary.json');
    await release.remove(9);

    expect(github.sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
      'GET https://api.github.com/repos/o/r/releases/tags/channel-canary',
      'GET https://api.github.com/repos/o/r/releases/7/assets?per_page=100',
      'POST https://uploads.github.com/repos/o/r/releases/7/assets?name=canary.json.next',
      'PATCH https://api.github.com/repos/o/r/releases/assets/11',
      'DELETE https://api.github.com/repos/o/r/releases/assets/9',
    ]);
    expect(github.sent[2]).toMatchObject({
      body: NEW,
      headers: { 'Content-Type': 'application/json' },
    });
    expect(github.sent[3]?.body).toBe('{"name":"canary.json"}');
    for (const request of github.sent) {
      expect(request.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
    }
  });

  it('turns an answer that is not OK into an HttpError, without the token', async () => {
    const github = fakeGitHub(() => new Response('Server Error', { status: 500 }));

    const failure = await releaseOn(github)
      .list()
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(HttpError);
    expect((failure as HttpError).status).toBe(500);
    expect((failure as HttpError).message).not.toContain(TOKEN);
    expect(mayPass(failure)).toBe(true);
  });

  it('reads how long a rate limit asks to wait', async () => {
    const github = fakeGitHub(
      () => new Response('secondary rate limit', { status: 403, headers: { 'Retry-After': '60' } }),
    );

    const failure = await releaseOn(github)
      .list()
      .catch((error: unknown) => error);

    expect((failure as HttpError).retryAfterMs).toBe(60_000);
    expect(mayPass(failure)).toBe(true);
  });

  it('reads how long a used-up hour of requests asks to wait', async () => {
    const reset = Math.ceil(Date.now() / 1000) + 30;
    const github = fakeGitHub(
      () =>
        new Response('API rate limit exceeded', {
          status: 403,
          headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(reset) },
        }),
    );

    const failure = await releaseOn(github)
      .list()
      .catch((error: unknown) => error);

    expect((failure as HttpError).retryAfterMs).toBeGreaterThan(28_000);
    expect((failure as HttpError).retryAfterMs).toBeLessThanOrEqual(31_000);
    expect(mayPass(failure)).toBe(true);
  });

  it('asks no wait of a refusal that is not a rate limit, though it used up the hour', async () => {
    const github = fakeGitHub(
      () =>
        new Response('Validation Failed', {
          status: 422,
          headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': '4102444800' },
        }),
    );

    const failure = await releaseOn(github)
      .list()
      .catch((error: unknown) => error);

    expect((failure as HttpError).retryAfterMs).toBeUndefined();
    expect(mayPass(failure)).toBe(false);
  });

  it('counts an asset already gone as removed', async () => {
    const github = fakeGitHub(() => new Response('Not Found', { status: 404 }));

    await expect(releaseOn(github).remove(9)).resolves.toBeUndefined();
  });
});
