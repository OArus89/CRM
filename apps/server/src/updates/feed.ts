import { createHash } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import { z } from 'zod';
import type { Channel } from './manifest.ts';

/** This repository's releases in the GitHub API (architecture §8, Feeds). */
export const DEFAULT_FEED_URL = 'https://api.github.com/repos/OArus89/CRM';

const MANIFEST_LIMIT_BYTES = 1 << 20;
const MANIFEST_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 60 * 60_000;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const MAX_REDIRECTS = 5;

/** Why the feed could not serve what was asked. */
export class FeedError extends Error {}

const releaseSchema = z.object({
  assets: z.array(z.object({ name: z.string(), url: z.url() })),
});

export type FeedOptions = {
  /** The repository in the GitHub API, such as DEFAULT_FEED_URL. */
  readonly url: string;
  /** The read-only feed token (architecture §8, Feed token). */
  readonly token: string;
  readonly userAgent: string;
};

/** Whether URL may be a feed: HTTPS, or plain HTTP on this machine, where the tests serve one. */
export function isFeedUrl(url: URL): boolean {
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
}

function checkFeedUrl(url: URL): void {
  if (!isFeedUrl(url)) throw new FeedError(`${url.origin} is neither HTTPS nor this machine`);
}

/**
 * The `github` feed (architecture §8, Feeds): a channel's manifest is an asset of its rolling
 * release, channel-canary or channel-stable, and a release tarball an asset of its release. It is
 * untrusted transport: what it serves counts only once the manifest's signature and the tarball's
 * SHA-256 check out. The token goes to the feed's own origin only. GitHub answers there with a
 * redirect to its file host, which is followed without the token.
 */
export class GithubFeed {
  readonly #base: URL;
  readonly #token: string;
  readonly #userAgent: string;

  constructor(options: FeedOptions) {
    this.#base = new URL(options.url.endsWith('/') ? options.url : `${options.url}/`);
    checkFeedUrl(this.#base);
    this.#token = options.token;
    this.#userAgent = options.userAgent;
  }

  /** The text of CHANNEL's manifest, or undefined while the channel has none. */
  async manifest(channel: Channel): Promise<string | undefined> {
    const signal = AbortSignal.timeout(MANIFEST_TIMEOUT_MS);
    const url = new URL(`releases/tags/channel-${channel}`, this.#base);
    const response = await this.#withToken(url, 'application/vnd.github+json', 'follow', signal);
    if (response.status === 404) {
      await response.body?.cancel();
      await this.#checkRepository(signal);
      return undefined;
    }
    await ok(response);
    let release: z.output<typeof releaseSchema>;
    try {
      release = releaseSchema.parse(await response.json());
    } catch {
      throw new FeedError(`the ${channel} release is not described the way GitHub describes one`);
    }
    const asset = release.assets.find(({ name }) => name === `${channel}.json`);
    if (asset === undefined) throw new FeedError(`the ${channel} release has no ${channel}.json`);
    return await readText(await this.#open(asset.url, signal), MANIFEST_LIMIT_BYTES);
  }

  /**
   * Downloads URL into FILE, which must not exist yet, checking its size and SHA-256. FILE is
   * closed when this returns, even when it fails, so the caller can remove it.
   */
  async download(
    url: string,
    file: string,
    expected: { readonly size: number; readonly sha256: string },
  ): Promise<void> {
    const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
    const hash = createHash('sha256');
    let size = 0;
    const handle = await open(file, 'wx');
    try {
      const { body } = await this.#open(url, signal);
      if (body === null) throw new FeedError('the download is empty');
      for await (const chunk of chunks(body)) {
        size += chunk.byteLength;
        if (size > expected.size) {
          throw new FeedError(`it is larger than the ${expected.size} bytes the manifest names`);
        }
        hash.update(chunk);
        await writeAll(handle, chunk);
      }
    } finally {
      await handle.close();
    }
    if (size !== expected.size) {
      throw new FeedError(`it has ${size} bytes, not the ${expected.size} the manifest names`);
    }
    if (hash.digest('hex') !== expected.sha256) {
      throw new FeedError('its SHA-256 is not the one the manifest names');
    }
  }

  /**
   * After a 404 for a release: GitHub answers 404 too for a private repository the token can't
   * see, which must not pass for a channel that has no release yet.
   */
  async #checkRepository(signal: AbortSignal): Promise<void> {
    const repository = new URL(this.#base.href.replace(/\/$/, ''));
    const response = await this.#withToken(
      repository,
      'application/vnd.github+json',
      'follow',
      signal,
    );
    if (response.status === 404) {
      await response.body?.cancel();
      throw new FeedError(`the feed token can't see ${repository.pathname} (HTTP 404)`);
    }
    await (await ok(response)).body?.cancel();
  }

  /** A file of the feed: with the token on the feed's origin, without it anywhere else. */
  async #open(url: string, signal: AbortSignal): Promise<Response> {
    const target = new URL(url);
    checkFeedUrl(target);
    if (target.origin !== this.#base.origin)
      return await ok(await this.#withoutToken(target, signal));
    const response = await this.#withToken(target, 'application/octet-stream', 'manual', signal);
    if (response.status < 300 || response.status > 399) return await ok(response);
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (location === null) throw new FeedError(`a redirect from ${target.origin} names no address`);
    const next = new URL(location, target);
    checkFeedUrl(next);
    return await ok(await this.#withoutToken(next, signal));
  }

  #withToken(
    url: URL,
    accept: string,
    redirect: 'follow' | 'manual',
    signal: AbortSignal,
  ): Promise<Response> {
    return fetch(url, {
      headers: {
        accept,
        authorization: `Bearer ${this.#token}`,
        'user-agent': this.#userAgent,
        'x-github-api-version': '2022-11-28',
      },
      redirect,
      signal,
    });
  }

  /** Follows redirects itself, so that each address must be HTTPS or this machine too. */
  async #withoutToken(url: URL, signal: AbortSignal): Promise<Response> {
    let next = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      checkFeedUrl(next);
      const response = await fetch(next, {
        headers: { accept: 'application/octet-stream', 'user-agent': this.#userAgent },
        redirect: 'manual',
        signal,
      });
      if (response.status < 300 || response.status > 399) return response;
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (location === null) throw new FeedError(`a redirect from ${next.origin} names no address`);
      next = new URL(location, next);
    }
    throw new FeedError(`more than ${MAX_REDIRECTS} redirects`);
  }
}

async function ok(response: Response): Promise<Response> {
  if (response.ok) return response;
  await response.body?.cancel();
  throw new FeedError(
    response.status === 401 || response.status === 403
      ? `the feed refused the token (HTTP ${response.status})`
      : `the feed answered HTTP ${response.status}`,
  );
}

async function readText(response: Response, limit: number): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  if (response.body !== null) {
    for await (const chunk of chunks(response.body)) {
      size += chunk.byteLength;
      if (size > limit) throw new FeedError(`the manifest is larger than ${limit} bytes`);
      parts.push(chunk);
    }
  }
  return Buffer.concat(parts).toString('utf8');
}

async function writeAll(handle: FileHandle, chunk: Uint8Array): Promise<void> {
  for (let offset = 0; offset < chunk.byteLength;) {
    offset += (await handle.write(chunk, offset)).bytesWritten;
  }
}

/** The chunks of a response body, cancelling it when the reader stops early. */
async function* chunks(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let finished = false;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) {
        finished = true;
        return;
      }
      yield next.value;
    }
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
