// The licence texts of the third-party packages a release bundles, which their licences ask to go
// along with every copy (#44). The server bundle has them in server/THIRD-PARTY-NOTICES.txt, and
// the web client in THIRD-PARTY-NOTICES.txt beside its index.html, where the server serves it.
import { existsSync, type Dirent } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

/** The notices file: in the server bundle's server/ folder, and beside the web client's index.html. */
export const NOTICES_FILE = 'THIRD-PARTY-NOTICES.txt';

/**
 * The licence texts of the packages that publish none, in a folder for each version that they were
 * checked for (packaging/licences/README.md).
 */
const SUPPLIED_DIR = path.join(import.meta.dirname, 'licences');

/**
 * A package's licence: LICENSE, LICENCE or COPYING, in the singular or the plural, with any ending,
 * or a font's OFL.txt.
 */
const LICENCE_FILE = /^(?:licen[cs]e|copying|ofl(?:[-._]|$))/i;

/**
 * A package's notices, which go along with its licence: NOTICE, CopyrightNotice.txt, and those of
 * the third-party code it holds, such as THIRD-PARTY-LICENSE or ThirdPartyNoticeText.txt.
 */
const NOTICE_FILE = /notice|third[-_]?party/i;

/** Code and data, which no licence text is in, whatever their names. */
const CODE_FILE = /\.(?:[cm]?[jt]sx?|json|map)$/i;

/** What a web client's output holds that can carry third-party code: code, styles and fonts. */
const CODE_OUTPUT = /\.(?:[cm]?js|wasm|css|woff2?|ttf|otf|eot)$/i;

/** A third-party package that a bundle holds code of, with the texts its licence asks to go along. */
export interface BundledPackage {
  readonly name: string;
  readonly version: string;
  /** The licence its package.json declares, such as MIT. */
  readonly license: string;
  /**
   * Its licence files, or the ones packaging/licences/ supplies for it, then its notice files.
   */
  readonly texts: readonly { readonly file: string; readonly text: string }[];
}

/**
 * The third-party packages that FILES belong to, the files a bundler took in: a file in a
 * node_modules folder belongs to the package right below the last node_modules in its path. Our
 * own code is elsewhere, and is left out. Either slash separates the folders of a path.
 *
 * Fails when packages have no licence file, neither their own nor one for their version in
 * SUPPLIED (packaging/licences/ unless a test names another), naming every such package. A notice
 * file alone is no licence.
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
    const licences = own.filter(isLicence);
    const texts = [
      ...(licences.length > 0
        ? licences
        : (await textsIn(path.join(supplied, key))).filter(isLicence)),
      ...own.filter((text) => !isLicence(text)),
    ];
    if (!texts.some(isLicence)) missing.push(key);
    packages.set(key, { ...manifest, texts });
  }
  if (missing.length > 0) {
    throw new Error(
      `No licence text for ${missing.sort().join(', ')}: add each, as its authors publish it for that version, in packaging/licences/<name>@<version>/ (packaging/licences/README.md)`,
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

/**
 * Fails if FILES, the files a bundler took in for WHAT, hold any third-party code, whatever its
 * licence: WHAT ships no licence texts.
 */
export function ownCodeOnly(what: string, files: Iterable<string>): void {
  const names = new Set<string>();
  for (const file of files) {
    const root = packageRootOf(file);
    if (root !== undefined) names.add(packageNameOf(root));
  }
  if (names.size > 0) {
    throw new Error(
      `${what} bundles ${[...names].sort().join(', ')}, and may bundle no third-party code: it ships no licence texts`,
    );
  }
}

/**
 * The files of the INPUTS an esbuild metafile lists, which it names relative to ROOT. Fails on an
 * input in a plugin's namespace, such as `virtual:thing`, whose code the notices can't place.
 */
export function filesOfMetafile(inputs: Iterable<string>, root: string): string[] {
  return [...inputs].map((input) => {
    // Two characters at least, so that a drive letter is no namespace.
    if (/^[\w-]{2,}:/.test(input)) {
      throw new Error(
        `esbuild took in ${input}, from a plugin's namespace, whose code the notices can't place`,
      );
    }
    return path.resolve(root, input);
  });
}

/**
 * The files of the module IDS that Vite's bundler reports: a file's path, with a query after it
 * for some, or a virtual module's name, which starts with a NUL. VIRTUAL names the package of each
 * kind of virtual module, by the start of its name, as a file in that package. Fails on any other
 * virtual module, and on an ID that is neither, whose code the notices can't place.
 */
export function filesOfModuleIds(
  ids: Iterable<string>,
  virtual: readonly (readonly [prefix: string, file: string])[],
): string[] {
  return [...ids].map((id) => {
    if (!id.startsWith('\0')) {
      const file = id.replace(/\?.*$/s, '');
      if (!path.isAbsolute(file)) {
        throw new Error(
          `The bundle holds ${JSON.stringify(id)}, a module of no file, whose code the notices can't place`,
        );
      }
      return file;
    }
    const source = virtual.find(([prefix]) => id.startsWith(prefix));
    if (source === undefined) {
      throw new Error(
        `The bundle holds ${JSON.stringify(id)}, a virtual module of no known package: name its package in thirdPartyNotices (apps/web/vite.config.ts)`,
      );
    }
    return source[1];
  });
}

/**
 * What the CSS files among FILES take in, which the bundler never sees as modules: Tailwind and
 * Vite copy what @import names into the CSS, @reference lets @apply copy from it, and @plugin runs a
 * package that writes CSS. Gives the package.json of each third-party package so taken in.
 *
 * Follows the CSS files taken in, ours and the packages', as Tailwind and Vite find them: a name
 * is first a file beside the one that takes it in (NAME, NAME.css or NAME/index.css), then a
 * package, in the node_modules folders above that file, whose CSS its package.json names. A
 * package of the workspace is ours. Fails on what it can't follow, rather than miss what it brings
 * in: a file or package it can't find, a path from the root, @config, and a plugin of our own,
 * whose JavaScript can bring packages in unseen.
 */
export async function cssImportsOf(files: Iterable<string>): Promise<string[]> {
  const queue = [...files].filter((file) => /\.css$/i.test(file));
  const seen = new Set(queue);
  const packages = new Set<string>();
  const follow = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    queue.push(file);
  };
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    const css = (await readFile(file, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [rule, name = '', rest = ''] of css.matchAll(CSS_AT_RULE)) {
      const refuse = (why: string): never => {
        throw new Error(
          `${file} has ${JSON.stringify(rule.trim())}, which the notices can't follow: ${why}`,
        );
      };
      const specifier =
        CSS_SPECIFIER.exec(rest)
          ?.slice(1)
          .find((part) => part !== undefined) ?? refuse('it names nothing they can read');
      // A URL, which the browser fetches, and no copy is made of.
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(specifier)) continue;
      if (name === 'config') refuse('a JavaScript config can bring plugins in unseen: use @plugin');
      if (specifier.startsWith('/')) refuse('take a file in by a path relative to this one');
      const relative = specifier.startsWith('.');
      if (name === 'plugin') {
        // A plugin that a package's own CSS names by a path is that package's code.
        const owner = relative ? packageRootOf(file) : undefined;
        if (owner !== undefined) {
          packages.add(path.join(owner, 'package.json'));
          continue;
        }
        const found = relative ? undefined : await packageOf(specifier, file);
        // Ours, by a path or from the workspace, is refused.
        const plugin =
          found?.thirdParty === true
            ? found
            : refuse('a plugin of our own can bring packages in unseen');
        packages.add(path.join(plugin.dir, 'package.json'));
        continue;
      }
      const beside = await cssFileAt(path.resolve(path.dirname(file), specifier));
      if (beside !== undefined) {
        follow(beside);
        continue;
      }
      if (relative) refuse('no such file');
      const found = await packageOf(specifier, file);
      if (found.thirdParty) packages.add(path.join(found.dir, 'package.json'));
      follow(await styleOf(found.dir, found.subpath, file));
    }
  }
  return [...packages].sort();
}

/** An at-rule that takes something in: its name, then the rest of it. */
const CSS_AT_RULE = /@(import|reference|plugin|config)\b([^;{}]*)/g;

/** What an at-rule takes in: a string, or a URL, quoted or not. */
const CSS_SPECIFIER =
  /^\s*(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^"'()\s]+))\s*\)|"([^"]+)"|'([^']+)')/;

/** The file that FILE names in CSS, as Tailwind and Vite look for it: FILE, FILE.css or FILE/index.css. */
async function cssFileAt(file: string): Promise<string | undefined> {
  for (const candidate of [file, `${file}.css`, path.join(file, 'index.css')]) {
    if (await isFile(candidate)) return candidate;
  }
  return undefined;
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * The package that SPECIFIER, imported by FILE, names: its folder, whether it is third-party, and
 * the path within it that SPECIFIER names, if any.
 */
async function packageOf(
  specifier: string,
  file: string,
): Promise<{ readonly dir: string; readonly thirdParty: boolean; readonly subpath: string }> {
  const parts = specifier.split('/');
  const nameLength = specifier.startsWith('@') ? 2 : 1;
  const name = parts.slice(0, nameLength).join('/');
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', ...name.split('/'));
    if (existsSync(path.join(candidate, 'package.json'))) {
      const real = await realpath(candidate);
      return {
        dir: real,
        thirdParty: packageRootOf(path.join(real, 'package.json')) !== undefined,
        subpath: parts.slice(nameLength).join('/'),
      };
    }
    if (path.dirname(dir) === dir) break;
  }
  throw new Error(`${file} imports ${specifier}, which no node_modules folder above it holds`);
}

/**
 * The CSS file that SUBPATH of the package in DIR names, as Tailwind finds it: by the `style`
 * condition of its exports, or a string one; else, for the package itself, its `style` field or
 * index.css, and for a subpath, the file it names as any other (cssFileAt). Fails, naming
 * IMPORTER, when there is none.
 */
async function styleOf(dir: string, subpath: string, importer: string): Promise<string> {
  const manifest = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')) as {
    readonly exports?: unknown;
    readonly style?: unknown;
  };
  const exported =
    typeof manifest.exports === 'object' && manifest.exports !== null
      ? (manifest.exports as Record<string, unknown>)[subpath === '' ? '.' : `./${subpath}`]
      : undefined;
  const candidates = [
    typeof exported === 'string' ? exported : undefined,
    typeof exported === 'object' && exported !== null && 'style' in exported
      ? exported.style
      : undefined,
    ...(subpath === '' ? [manifest.style, 'index.css'] : []),
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const css = path.join(dir, candidate);
    if (/\.css$/i.test(css) && (await isFile(css))) return css;
  }
  const file = subpath === '' ? undefined : await cssFileAt(path.join(dir, subpath));
  if (file !== undefined) return file;
  throw new Error(
    `${importer} imports ${subpath === '' ? 'the package' : subpath} in ${dir}, whose CSS the notices can't find`,
  );
}

/**
 * What of the web client's output in DIR can carry third-party code that the notices don't list:
 * code, styles and fonts other than LISTED, the chunks and the styles the build made. A worker, a
 * service worker or a file copied from public/ would be such a file.
 */
export async function unlistedCodeIn(dir: string, listed: ReadonlySet<string>): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && CODE_OUTPUT.test(entry.name))
    .map((entry) =>
      path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
    )
    .filter((file) => !listed.has(file))
    .sort();
}

/** The folder of the package that FILE belongs to, if a third-party package. */
function packageRootOf(file: string): string | undefined {
  const parts = file.split(/[\\/]/);
  const at = parts.lastIndexOf('node_modules');
  if (at < 0) return undefined;
  const end = at + (parts[at + 1]?.startsWith('@') === true ? 3 : 2);
  return parts.length < end ? undefined : parts.slice(0, end).join(path.sep);
}

/** The name of the package in ROOT (packageRootOf), as its folders give it. */
function packageNameOf(root: string): string {
  const parts = root.split(path.sep);
  return parts.slice(parts.lastIndexOf('node_modules') + 1).join('/');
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

function isLicence(text: BundledPackage['texts'][number]): boolean {
  return LICENCE_FILE.test(text.file);
}

/**
 * The licence and notice files in DIR, by name, with LF line endings; none if DIR isn't there.
 */
async function textsIn(dir: string): Promise<BundledPackage['texts'][number][]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const named = entries
    .filter(
      (entry) =>
        (LICENCE_FILE.test(entry.name) || NOTICE_FILE.test(entry.name)) &&
        !CODE_FILE.test(entry.name),
    )
    .map((entry) => entry.name)
    .sort();
  // Files, and links to files: never a folder, whatever its name.
  const isFile = await Promise.all(
    named.map(async (name) => (await stat(path.join(dir, name))).isFile()),
  );
  const files = named.filter((_, at) => isFile[at]);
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
