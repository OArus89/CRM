/** A release version, such as 1.4.0 or 1.4.0-canary.7: the launcher and install.sh accept the same. */
export const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

const NUMERIC = /^\d+$/;

function parse(version: string): { core: number[]; pre: string[] } {
  if (!VERSION_PATTERN.test(version)) throw new Error(`${version} is not a release version`);
  const [core = '', pre] = version.split(/-(.*)/s);
  return { core: core.split('.').map(Number), pre: pre ? pre.split('.') : [] };
}

/**
 * SemVer precedence, as install.sh's compare_versions: negative when A is older than B, 0 when
 * they are the same, positive when A is newer. So 1.4.0-canary.2 is older than 1.4.0-canary.10,
 * which is older than 1.4.0.
 */
export function compareVersions(a: string, b: string): number {
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i += 1) {
    const difference = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  if (x.pre.length === 0 || y.pre.length === 0) return Math.sign(y.pre.length - x.pre.length);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i += 1) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (NUMERIC.test(p) && NUMERIC.test(q)) {
      if (Number(p) !== Number(q)) return Math.sign(Number(p) - Number(q));
    } else if (NUMERIC.test(p) || NUMERIC.test(q)) {
      return NUMERIC.test(p) ? -1 : 1;
    } else if (p !== q) {
      return p < q ? -1 : 1;
    }
  }
  return 0;
}
