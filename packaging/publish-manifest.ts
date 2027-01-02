// canary.yml: puts a channel's signed manifest, such as canary.json, on the channel's rolling
// release (release-process §4), so that a failure never leaves the channel without one.
//
// `gh release upload --clobber` deletes the old asset before it uploads the new one. Once, the
// delete answered HTTP 500 after it had gone through, gh stopped there, and the canary channel had
// no canary.json until the next merge (#124). Here the new manifest goes up whole under another
// name first. Only then does the old one step aside and the new one take its name: two quick
// renames, between which a server finds no manifest for a moment and checks again later. Each
// call is retried on what may pass, longer while the channel may have no manifest, and each try
// reads the release afresh, so that a try whose answer was lost is never done twice. If the new
// one can't take the name, the old one gets it back.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export type Asset = { readonly id: number; readonly name: string };

/** The calls publishing makes on one release. */
export type ReleaseAssets = {
  /** The release's assets, read afresh. */
  readonly list: () => Promise<readonly Asset[]>;
  /** Uploads BODY as an asset named NAME, and answers its ID once it is whole. */
  readonly upload: (name: string, body: Uint8Array) => Promise<number>;
  /** Removes the asset; one already gone counts as removed. */
  readonly remove: (id: number) => Promise<void>;
  readonly rename: (id: number, name: string) => Promise<void>;
};

export type Retries = {
  /** The pauses before each try after the first, in milliseconds: one try more than pauses. */
  readonly pauses: readonly number[];
  /** The pauses for calls made while the channel may have no manifest; `pauses` if not given. */
  readonly urgentPauses?: readonly number[];
  readonly sleep?: (ms: number) => Promise<void>;
  /** Told of each retry. */
  readonly log?: (message: string) => void;
  /** Told of what publishing leaves behind without failing, such as an asset it couldn't remove. */
  readonly warn?: (message: string) => void;
};

/** A request that GitHub answered with STATUS, and asked to wait RETRY_AFTER_MS before the next. */
export class HttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | undefined;

  constructor(status: number, message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Something publishing found that no retry changes. */
export class PublishError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublishError';
  }
}

/**
 * Whether a failed call may pass if made again: no answer at all, a server error, a timeout, or a
 * rate limit, which GitHub answers with 429, or with 403 and a time to wait.
 */
export function mayPass(error: unknown): boolean {
  if (error instanceof HttpError) {
    const { status } = error;
    return status >= 500 || status === 408 || status === 429 || error.retryAfterMs !== undefined;
  }
  return !(error instanceof PublishError);
}

/** The pauses canary.yml waits between tries: three tries over about 40 seconds. */
export const PAUSES_MS: readonly number[] = [10_000, 30_000];

/**
 * The pauses while the channel may have no manifest: six tries over about four minutes. With every
 * call at its time limit, a failed swap and the restore after it still end well within the canary
 * job's time limit.
 */
export const URGENT_PAUSES_MS: readonly number[] = [5_000, 15_000, 30_000, 60_000, 120_000];

/** The longest wait a rate limit's answer can impose on one try. */
const MAX_RETRY_AFTER_MS = 60_000;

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
  const urgent: Retries = { ...retries, pauses: retries.urgentPauses ?? retries.pauses };
  const warn = retries.warn ?? (() => {});

  const mend = `If the release has no ${name}, rename ${previous} back to ${name} on it, or run the workflow again.`;

  // A run that stopped between the renames left the channel without a manifest: the previous one
  // takes its name back first, so that the channel has one while this run uploads. Usually the
  // channel has one, and nothing is at risk: normal pauses.
  await retried(() => restore(release, name, previous), retries, `putting ${previous} back`).catch(
    (error: unknown) => {
      throw new PublishError(`${describe(error)}. ${mend}`);
    },
  );

  // Each try starts with none under the new name, so that one left by a stopped run, by a failed
  // upload or by a try whose answer was lost never gets in the way, and never counts as whole.
  const uploaded = await retried(
    async () => {
      for (const stale of named(await release.list(), next)) await release.remove(stale.id);
      return release.upload(next, body);
    },
    retries,
    `uploading ${next}`,
  );

  // The current one steps aside, kept until the new one has its name. Each try does what is left,
  // as the release now shows it, so one whose answer was lost is never done again.
  try {
    await retried(
      async () => {
        const assets = await release.list();
        const mine = assets.find((asset) => asset.id === uploaded);
        // Not yet listed, maybe: GitHub's lists can lag behind its writes.
        if (mine === undefined) throw new Error(`the ${next} just uploaded isn't listed`);
        if (mine.name === name) return;
        const current = named(assets, name);
        if (current.length > 0) {
          for (const stale of named(assets, previous)) await release.remove(stale.id);
          for (const asset of current) await release.rename(asset.id, previous);
        }
        await release.rename(uploaded, name);
      },
      urgent,
      `putting ${next} in place of ${name}`,
    );
  } catch (error) {
    // The last rename may have gone through with its answer lost: then the new one has the name.
    // Otherwise the previous one gets it back, if nothing has it: better that than none.
    const outcome = await retried(
      async () => {
        const assets = await release.list();
        if (assets.some(({ id, name: at }) => id === uploaded && at === name)) return 'placed';
        if (named(assets, name).length === 0) {
          const [aside] = named(assets, previous);
          if (aside !== undefined) await release.rename(aside.id, name);
        }
        return 'restored';
      },
      urgent,
      `putting ${previous} back`,
    ).catch((restoring: unknown) => {
      throw new PublishError(
        `Publishing failed: ${describe(error)}. Putting ${previous} back failed: ` +
          `${describe(restoring)}. ${mend}`,
      );
    });
    if (outcome === 'restored') {
      throw new PublishError(`Publishing failed: ${describe(error)}. ${mend}`);
    }
  }

  await retried(
    async () => {
      for (const asset of named(await release.list(), previous)) await release.remove(asset.id);
    },
    retries,
    `removing ${previous}`,
  ).catch((error: unknown) => {
    warn(`${previous} stays on the release until the next run removes it: ${describe(error)}`);
  });

  const listed = await retried(() => release.list(), retries, 'checking the release').catch(
    (error: unknown) => {
      warn(`The release couldn't be checked after publishing: ${describe(error)}`);
      return undefined;
    },
  );
  if (listed === undefined) return;
  const published = named(listed, name);
  if (published.length !== 1 || published[0]?.id !== uploaded) {
    throw new PublishError(`the release doesn't hold the new ${name} alone under that name`);
  }
}

/** Gives the previous manifest NAME again, if the release has none under NAME. */
async function restore(release: ReleaseAssets, name: string, previous: string): Promise<void> {
  const assets = await release.list();
  if (named(assets, name).length > 0) return;
  const [aside] = named(assets, previous);
  if (aside !== undefined) await release.rename(aside.id, name);
}

async function retried<T>(act: () => Promise<T>, retries: Retries, what: string): Promise<T> {
  const sleep =
    retries.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await act();
    } catch (error) {
      const pause = retries.pauses[attempt];
      if (pause === undefined || !mayPass(error)) throw error;
      const asked = error instanceof HttpError ? (error.retryAfterMs ?? 0) : 0;
      const wait = Math.max(pause, Math.min(asked, MAX_RETRY_AFTER_MS));
      retries.log?.(
        commandText(`${what}: ${describe(error)}; trying again in ${Math.ceil(wait / 1000)} s`),
      );
      await sleep(wait);
    }
  }
}

function named(assets: readonly Asset[], name: string): readonly Asset[] {
  return assets.filter((asset) => asset.name === name);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** MESSAGE as the text of a workflow command, such as `::warning::`, which ends at a line break. */
export function commandText(message: string): string {
  return message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

/** The time limit of a request that changes or lists assets, which are small answers. */
const REQUEST_TIMEOUT_MS = 20_000;
/** The time limit of an upload. A manifest is a few kilobytes. */
const UPLOAD_TIMEOUT_MS = 60_000;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * The assets of the release tagged TAG in REPOSITORY (`owner/name`), through the GitHub REST API at
 * API, with TOKEN. The release is looked up once, on the first call that succeeds.
 */
export function githubRelease(options: {
  readonly repository: string;
  readonly tag: string;
  readonly token: string;
  readonly api?: string | undefined;
  readonly fetch?: Fetch;
}): ReleaseAssets {
  const api = (options.api ?? 'https://api.github.com').replace(/\/+$/, '');
  const call: Fetch = options.fetch ?? ((url, init) => fetch(url, init));
  const repo = `${api}/repos/${options.repository}`;
  let found: { readonly id: number; readonly uploads: string } | undefined;

  async function request(
    method: string,
    url: string,
    init: RequestInit & { readonly timeoutMs?: number } = {},
  ): Promise<Response> {
    const { timeoutMs = REQUEST_TIMEOUT_MS, ...rest } = init;
    const response = await call(url, {
      ...rest,
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${options.token}`,
        'User-Agent': 'motoservice-release',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(rest.headers as Record<string, string> | undefined),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new HttpError(
        response.status,
        `${method} ${url}: HTTP ${response.status} ${text.slice(0, 200)}`.trim(),
        // A rate limit asks for a wait; another refusal never passes, however long it waits.
        response.status === 403 || response.status === 429 ? retryAfterOf(response) : undefined,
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
        timeoutMs: UPLOAD_TIMEOUT_MS,
      });
      return assetOf(await response.json(), url).id;
    },
    async remove(id) {
      try {
        const response = await request('DELETE', `${repo}/releases/assets/${id}`);
        await response.body?.cancel();
      } catch (error) {
        // Gone already: a try whose answer was lost removed it.
        if (!(error instanceof HttpError && error.status === 404)) throw error;
      }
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

/**
 * How long a refusal asks to wait, in milliseconds: its Retry-After, or the reset of a rate limit
 * used up. Undefined when it asks nothing.
 */
function retryAfterOf(response: Response): number | undefined {
  const after = response.headers.get('retry-after');
  if (after !== null && /^\d+$/.test(after.trim())) return Number(after.trim()) * 1000;
  if (response.headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    if (Number.isFinite(reset) && reset > 0) return Math.max(0, reset * 1000 - Date.now());
  }
  return undefined;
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
  try {
    await publishManifest(
      githubRelease({ repository, tag, token, api: process.env.GITHUB_API_URL }),
      name,
      await readFile(file),
      {
        pauses: PAUSES_MS,
        urgentPauses: URGENT_PAUSES_MS,
        log: (message) => console.log(message),
        warn: (message) => console.log(`::warning::${commandText(message)}`),
      },
    );
  } catch (error) {
    console.log(`::error::${commandText(describe(error))}`);
    process.exit(1);
  }
  console.log(`Published ${name} on the ${tag} release`);
}
