// canary.yml: puts a channel's signed manifest, such as canary.json, on the channel's rolling
// release (release-process §4), so that a failure never leaves the channel without one.
//
// `gh release upload --clobber` deletes the old asset before it uploads the new one, so an upload
// that failed once left the canary channel with no canary.json until the next merge (#124). Here
// the new manifest goes up whole under another name first. Only then does the old one step aside,
// and the new one take its name: two quick renames, between which a server finds no manifest for
// a moment and checks again later. Each call is retried on what may pass, and each try reads the
// release afresh, so that a try whose answer was lost is never done twice.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export type Asset = { readonly id: number; readonly name: string };

/** The calls publishing makes on one release. */
export type ReleaseAssets = {
  /** The release's assets, read afresh. */
  readonly list: () => Promise<readonly Asset[]>;
  /** Uploads BODY as an asset named NAME, and answers its ID once it is whole. */
  readonly upload: (name: string, body: Uint8Array) => Promise<number>;
  readonly remove: (id: number) => Promise<void>;
  readonly rename: (id: number, name: string) => Promise<void>;
};

export type Retries = {
  /** The pause before each try after the first, in milliseconds: one try more than pauses. */
  readonly pauses: readonly number[];
  readonly sleep?: (ms: number) => Promise<void>;
  /** Told of what publishing leaves behind without failing, such as an asset it couldn't remove. */
  readonly warn?: (message: string) => void;
};

/** A request that GitHub answered with STATUS. */
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

/** Something publishing found that no retry changes. */
export class PublishError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublishError';
  }
}

/** Whether a failed call may pass if made again: no answer at all, a server error or a rate limit. */
export function mayPass(error: unknown): boolean {
  if (error instanceof HttpError) return error.status >= 500 || error.status === 429;
  return !(error instanceof PublishError);
}

/** The pauses canary.yml waits between tries: three tries over about 40 seconds. */
export const PAUSES_MS: readonly number[] = [10_000, 30_000];

/**
 * Puts BODY on RELEASE as its asset NAME, in place of the one there, if any: uploaded as
 * `NAME.next`, then the current one renamed `NAME.prev`, the new one renamed NAME, and the previous
 * one removed. If the new one can't take the name, the previous one gets it back. Assets of other
 * names stay as they are.
 */
export async function publishManifest(
  release: ReleaseAssets,
  name: string,
  body: Uint8Array,
  retries: Retries,
): Promise<void> {
  const next = `${name}.next`;
  const previous = `${name}.prev`;
  const warn = retries.warn ?? (() => {});

  // Each try starts with none under the new name, so that one left by a stopped run, by a failed
  // upload or by a try whose answer was lost never gets in the way, and never counts as whole.
  const uploaded = await retried(async () => {
    for (const stale of named(await release.list(), next)) await release.remove(stale.id);
    return release.upload(next, body);
  }, retries);

  // The current one steps aside, and is kept until the new one has its name. With none current,
  // there is nothing to keep: a previous one that a run stopping between the renames left stays.
  await retried(async () => {
    const assets = await release.list();
    const current = named(assets, name);
    if (current.length === 0) return;
    for (const stale of named(assets, previous)) await release.remove(stale.id);
    for (const asset of current) await release.rename(asset.id, previous);
  }, retries);

  try {
    await retried(async () => {
      const mine = (await release.list()).find((asset) => asset.id === uploaded);
      if (mine === undefined) throw new PublishError(`the ${next} just uploaded is gone`);
      if (mine.name !== name) await release.rename(uploaded, name);
    }, retries);
  } catch (error) {
    // Better the previous manifest than none.
    await retried(async () => {
      const assets = await release.list();
      if (named(assets, name).length > 0) return;
      for (const asset of named(assets, previous).slice(0, 1)) await release.rename(asset.id, name);
    }, retries).catch((restoring: unknown) => {
      warn(`The previous ${name} couldn't be put back: ${describe(restoring)}`);
    });
    throw error;
  }

  await retried(async () => {
    for (const asset of named(await release.list(), previous)) await release.remove(asset.id);
  }, retries).catch((error: unknown) => {
    warn(`${previous} stays on the release until the next run removes it: ${describe(error)}`);
  });

  const published = named(await retried(() => release.list(), retries), name);
  if (published.length !== 1 || published[0]?.id !== uploaded) {
    throw new PublishError(`the release doesn't hold the new ${name} alone under that name`);
  }
}

async function retried<T>(act: () => Promise<T>, retries: Retries): Promise<T> {
  const sleep =
    retries.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await act();
    } catch (error) {
      const pause = retries.pauses[attempt];
      if (pause === undefined || !mayPass(error)) throw error;
      await sleep(pause);
    }
  }
}

function named(assets: readonly Asset[], name: string): readonly Asset[] {
  return assets.filter((asset) => asset.name === name);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Each request's time limit. A manifest is a few kilobytes. */
const REQUEST_TIMEOUT_MS = 60_000;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * The assets of the release tagged TAG in REPOSITORY (`owner/name`), through the GitHub REST API at
 * API, with TOKEN. The release is looked up once, on the first call that succeeds.
 */
export function githubRelease(options: {
  readonly repository: string;
  readonly tag: string;
  readonly token: string;
  readonly api?: string;
  readonly fetch?: Fetch;
}): ReleaseAssets {
  const api = (options.api ?? 'https://api.github.com').replace(/\/+$/, '');
  const call: Fetch = options.fetch ?? ((url, init) => fetch(url, init));
  const repo = `${api}/repos/${options.repository}`;
  let found: { readonly id: number; readonly uploads: string } | undefined;

  async function request(method: string, url: string, init: RequestInit = {}): Promise<Response> {
    const response = await call(url, {
      ...init,
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${options.token}`,
        'User-Agent': 'motoservice-release',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init.headers as Record<string, string> | undefined),
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new HttpError(
        response.status,
        `${method} ${url}: HTTP ${response.status} ${text.slice(0, 200)}`.trim(),
      );
    }
    return response;
  }

  async function release(): Promise<{ readonly id: number; readonly uploads: string }> {
    if (found !== undefined) return found;
    const url = `${repo}/releases/tags/${encodeURIComponent(options.tag)}`;
    const described: unknown = await (await request('GET', url)).json();
    if (
      !isRecord(described) ||
      typeof described.id !== 'number' ||
      typeof described.upload_url !== 'string'
    ) {
      throw new PublishError(`${url} doesn't describe a release`);
    }
    // upload_url is a URI template, such as .../assets{?name,label}.
    found = { id: described.id, uploads: described.upload_url.replace(/\{[^}]*\}$/, '') };
    return found;
  }

  return {
    async list() {
      const { id } = await release();
      const url = `${repo}/releases/${id}/assets?per_page=100`;
      const listed: unknown = await (await request('GET', url)).json();
      if (!Array.isArray(listed)) throw new PublishError(`${url} doesn't list assets`);
      return listed.map((asset: unknown) => assetOf(asset, url));
    },
    async upload(name, body) {
      const { uploads } = await release();
      const url = `${uploads}?name=${encodeURIComponent(name)}`;
      const response = await request('POST', url, {
        body,
        headers: { 'Content-Type': 'application/json' },
      });
      return assetOf(await response.json(), url).id;
    },
    async remove(id) {
      const response = await request('DELETE', `${repo}/releases/assets/${id}`);
      await response.body?.cancel();
    },
    async rename(id, name) {
      const url = `${repo}/releases/assets/${id}`;
      const response = await request('PATCH', url, {
        body: JSON.stringify({ name }),
        headers: { 'Content-Type': 'application/json' },
      });
      await response.body?.cancel();
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function assetOf(value: unknown, url: string): Asset {
  if (!isRecord(value) || typeof value.id !== 'number' || typeof value.name !== 'string') {
    throw new PublishError(`${url} answered something that isn't an asset`);
  }
  return { id: value.id, name: value.name };
}

if (import.meta.main) {
  const [tag, file] = process.argv.slice(2);
  const token = process.env.GH_TOKEN;
  const repository = process.env.GITHUB_REPOSITORY;
  if (tag === undefined || file === undefined || !token || !repository) {
    console.error(
      'Usage: GH_TOKEN=... GITHUB_REPOSITORY=owner/name node packaging/publish-manifest.ts <release tag> <manifest file>',
    );
    process.exit(2);
  }
  const name = path.basename(file);
  await publishManifest(
    githubRelease({ repository, tag, token, api: process.env.GITHUB_API_URL }),
    name,
    await readFile(file),
    {
      pauses: PAUSES_MS,
      warn: (message) => console.log(`::warning::${message}`),
    },
  );
  console.log(`Published ${name} on the ${tag} release`);
}
