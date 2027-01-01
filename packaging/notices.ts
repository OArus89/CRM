// The licence texts of the third-party packages a release bundles, which their licences ask to go
// along with every copy (#44). The server bundle has them in server/THIRD-PARTY-NOTICES.txt, and
// the web client in THIRD-PARTY-NOTICES.txt beside its index.html, where the server serves it.
import type { Dirent } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

/** The notices file: in the server bundle's server/ folder, and beside the web client's index.html. */
export const NOTICES_FILE = 'THIRD-PARTY-NOTICES.txt';

/** The licence texts of the packages that publish none (packaging/licences/README.md). */
const SUPPLIED_DIR = path.join(import.meta.dirname, 'licences');

/**
 * A package's licence and notice files: LICENSE, LICENCE, COPYING or NOTICE, in the singular or
 * the plural, with any ending, and those of the third-party code it holds, such as
 * THIRD-PARTY-LICENSE.
 */
const LICENCE_FILE = /^(?:third[-_]?party[-_]?)?(?:licen[cs]es?|copying|notices?)(?:[-._].*)?$/i;

/** A third-party package that a bundle holds code of, with the texts its licence asks to go along. */
export interface BundledPackage {
  readonly name: string;
  readonly version: string;
  /** The licence its package.json declares, such as MIT. */
  readonly license: string;
  /** Its licence and notice files, or the ones packaging/licences/ supplies for it. */
  readonly texts: readonly { readonly file: string; readonly text: string }[];
}

/**
 * The third-party packages that FILES belong to, the files a bundler took in: a file in a
 * node_modules folder belongs to the package right below the last node_modules in its path. Our
 * own code is elsewhere, and is left out. Either slash separates the folders of a path.
 *
 * Fails when packages have no licence text, neither their own nor one in SUPPLIED
 * (packaging/licences/ unless a test names another), naming every such package.
 */
export async function bundledPackages(
  files: Iterable<string>,
  supplied: string = SUPPLIED_DIR,
): Promise<BundledPackage[]> {
  const roots = new Set<string>();
  for (const file of files) {
    const root = packageRootOf(file);
    if (root !== undefined) roots.add(root);
  }
  const packages = new Map<string, BundledPackage>();
  const missing: string[] = [];
  for (const root of roots) {
    const manifest = await manifestOf(root);
    // The same version in two places, as pnpm keeps one for each set of peer dependencies.
    const key = `${manifest.name}@${manifest.version}`;
    if (packages.has(key)) continue;
    const own = await textsIn(root);
    const texts = own.length > 0 ? own : await textsIn(path.join(supplied, manifest.name));
    if (texts.length === 0) missing.push(key);
    packages.set(key, { ...manifest, texts });
  }
  if (missing.length > 0) {
    throw new Error(
      `No licence text for ${missing.sort().join(', ')}: add each, as its authors publish it, in packaging/licences/<name>/ (packaging/licences/README.md)`,
    );
  }
  return [...packages.values()].sort(byNameAndVersion);
}

/** The notices file of WHAT, such as "the server", which holds PACKAGES (bundledPackages). */
export function noticesText(what: string, packages: readonly BundledPackage[]): string {
  const rule = `\n\n${'='.repeat(78)}\n\n`;
  const sections = packages.map((pkg) =>
    [
      `${pkg.name} ${pkg.version} (${pkg.license})`,
      ...pkg.texts.map((text) => `--- ${text.file}\n\n${text.text}`),
    ].join('\n\n'),
  );
  const heading = `MotoService CRM: the third-party software in ${what}, with the licence texts that go along with it.`;
  return `${[heading, ...sections].join(rule)}\n`;
}

/** The folder of the package that FILE belongs to, if a third-party package. */
function packageRootOf(file: string): string | undefined {
  const parts = file.split(/[\\/]/);
  const at = parts.lastIndexOf('node_modules');
  if (at < 0) return undefined;
  const end = at + (parts[at + 1]?.startsWith('@') === true ? 3 : 2);
  return parts.length < end ? undefined : parts.slice(0, end).join(path.sep);
}

async function manifestOf(root: string): Promise<Omit<BundledPackage, 'texts'>> {
  const file = path.join(root, 'package.json');
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`${file}, of a package with bundled code, can't be read`, { cause: error });
  }
  const { name, version } = manifest;
  if (typeof name !== 'string' || typeof version !== 'string') {
    throw new Error(`${file} names no package, or no version of it`);
  }
  return { name, version, license: licenseOf(manifest) };
}

/** What package.json says of the licence: `license`, or the old `license.type` and `licenses`. */
function licenseOf(manifest: Record<string, unknown>): string {
  const typeOf = (value: unknown): string | undefined =>
    typeof value === 'string'
      ? value
      : typeof value === 'object' && value !== null && 'type' in value
        ? typeOf(value.type)
        : undefined;
  const { license, licenses } = manifest;
  const declared = Array.isArray(licenses)
    ? licenses.map((each) => typeOf(each) ?? 'unknown').join(' OR ')
    : typeOf(license);
  return declared === undefined || declared === '' ? 'no licence declared' : declared;
}

/** The licence and notice files in DIR, by name, with LF line endings; none if DIR isn't there. */
async function textsIn(dir: string): Promise<BundledPackage['texts'][number][]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const files = entries
    .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && LICENCE_FILE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  return Promise.all(
    files.map(async (file) => ({
      file,
      text: (await readFile(path.join(dir, file), 'utf8'))
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n')
        .trimEnd(),
    })),
  );
}

/** By name, then version, the same on every machine: no locale's collation. */
function byNameAndVersion(a: BundledPackage, b: BundledPackage): number {
  const first = a.name === b.name ? a.version : a.name;
  const second = a.name === b.name ? b.version : b.name;
  return first < second ? -1 : first > second ? 1 : 0;
}
