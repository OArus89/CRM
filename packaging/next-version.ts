// canary.yml: prints `version=X.Y.Z-canary.N` for $GITHUB_OUTPUT (release-process §5). X.Y.Z is
// the next SemVer from the Conventional Commits since the last stable tag; N is one more than the
// highest canary of X.Y.Z tagged so far.
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

/** The Android versionCode has room for canaries 1 to 998 of one version (release-process §4). */
export const MAX_CANARY = 998;

const STABLE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;
const CANARY_TAG = /^v(\d+\.\d+\.\d+)-canary\.(\d+)$/;
const HEADER = /^(\w+)(?:\([^)]*\))?(!)?: /;
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE: /m;

export type Commit = { readonly subject: string; readonly body: string };

type Core = readonly [number, number, number];

const PATCH = 0;
const MINOR = 1;
const MAJOR = 2;

/** The newest stable tag, as vX.Y.Z, or undefined before the first stable release. */
export function lastStableTag(tags: readonly string[]): string | undefined {
  let best: { tag: string; core: Core } | undefined;
  for (const tag of tags) {
    const match = STABLE_TAG.exec(tag);
    if (match === null) continue;
    const core: Core = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (best === undefined || compareCores(core, best.core) > 0) best = { tag, core };
  }
  return best?.tag;
}

/**
 * The next canary version after STABLE, the last stable tag (none before the first stable
 * release), from the commits since it and every tag in the repository. A breaking change bumps
 * the major version (the minor one before 1.0.0), a `feat` the minor, anything else the patch.
 */
export function nextCanaryVersion(
  stable: string | undefined,
  tags: readonly string[],
  commits: readonly Commit[],
): string {
  const match = stable === undefined ? null : STABLE_TAG.exec(stable);
  if (stable !== undefined && match === null) throw new Error(`${stable} is not a stable tag`);
  const base: Core =
    match === null ? [0, 0, 0] : [Number(match[1]), Number(match[2]), Number(match[3])];
  let bump = PATCH;
  for (const commit of commits) bump = Math.max(bump, bumpOf(commit));
  if (bump === MAJOR && base[0] === 0) bump = MINOR;
  const [major, minor, patch] = base;
  const next =
    bump === MAJOR
      ? `${major + 1}.0.0`
      : bump === MINOR
        ? `${major}.${minor + 1}.0`
        : `${major}.${minor}.${patch + 1}`;

  let highest = 0;
  for (const tag of tags) {
    const canary = CANARY_TAG.exec(tag);
    if (canary !== null && canary[1] === next) highest = Math.max(highest, Number(canary[2]));
  }
  if (highest >= MAX_CANARY) {
    throw new Error(
      `${next} has had ${highest} canaries, the most a version code allows: release it as stable first`,
    );
  }
  return `${next}-canary.${highest + 1}`;
}

function bumpOf({ subject, body }: Commit): number {
  const header = HEADER.exec(subject);
  if (header?.[2] === '!' || BREAKING_FOOTER.test(body)) return MAJOR;
  return header?.[1] === 'feat' ? MINOR : PATCH;
}

function compareCores(a: Core, b: Core): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

if (import.meta.main) {
  const tags = git('tag', '--list', 'v*').split('\n').filter(Boolean);
  // Stable tags reachable from HEAD count; one on another branch says nothing about this one.
  const stable = lastStableTag(git('tag', '--list', 'v*', '--merged', 'HEAD').split('\n'));
  const log = git(
    'log',
    '--format=%s%x1f%b%x1e',
    stable === undefined ? 'HEAD' : `${stable}..HEAD`,
  );
  const commits = log
    .split('\x1e')
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [subject = '', body = ''] = record.split('\x1f');
      return { subject, body };
    });
  console.log(`version=${nextCanaryVersion(stable, tags, commits)}`);
}
