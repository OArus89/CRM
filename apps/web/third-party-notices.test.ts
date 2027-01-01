import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build, type BuildEnvironmentOptions, type Plugin } from 'vite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { thirdPartyNotices } from './third-party-notices.ts';

type Files = Record<string, string | Uint8Array>;

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'motoservice-web-notices-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Writes FILES (path: content) into the project. */
async function project(files: Files): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, ...name.split('/'));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
}

/** The files of package NAME in the project's node_modules, with a licence unless told otherwise. */
function packageFiles(
  name: string,
  files: Files,
  { licence = true, ...fields }: { readonly licence?: boolean } & Record<string, unknown> = {},
): Files {
  const manifest = { name, version: '1.0.0', license: 'MIT', type: 'module', ...fields };
  return Object.fromEntries(
    Object.entries({
      'package.json': JSON.stringify(manifest),
      ...(licence ? { LICENSE: `The licence of ${name}` } : {}),
      ...files,
    }).map(([file, content]) => [`node_modules/${name}/${file}`, content]),
  );
}

/** A web client whose code, CSS and files come from a package each, some in a chunk loaded later. */
const CLIENT: Files = {
  'index.html':
    '<!doctype html><html><head><script type="module" src="/main.js"></script></head><body></body></html>',
  'main.js':
    "import { hello } from 'alpha';\nimport './style.css';\nconsole.log(hello);\nimport('./later.js').then((later) => later.show());\n",
  'later.js':
    "import 'epsilon/later.css';\nimport { shout } from 'epsilon';\nexport const show = () => console.log(shout(document.title));\n",
  'style.css':
    "@import 'beta';\n@font-face { font-family: Gamma; src: url('gamma/gamma.woff2'); }\n",
  ...packageFiles(
    'alpha',
    { 'index.js': "export const hello = 'hello';\n" },
    { exports: './index.js' },
  ),
  ...packageFiles('beta', { 'index.css': '.beta { color: red; }\n' }, { style: 'index.css' }),
  // Small enough for Vite to write it into the CSS as a data: URL, were it not a package's.
  ...packageFiles(
    'epsilon',
    {
      'index.js': 'export const shout = (text) => text.toUpperCase();\n',
      'later.css': '.later { color: blue; }\n',
    },
    { exports: { '.': './index.js', './later.css': './later.css' } },
  ),
  ...packageFiles('gamma', { 'gamma.woff2': new Uint8Array([119, 79, 70, 50, 0, 1, 0, 0]) }),
};

function buildClient(...plugins: Plugin[]) {
  return buildWith({}, ...plugins);
}

function buildWith(options: BuildEnvironmentOptions, ...plugins: Plugin[]) {
  return build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [thirdPartyNotices(), ...plugins],
    build: { outDir: 'dist', emptyOutDir: true, ...options },
  });
}

describe('thirdPartyNotices', { timeout: 30_000 }, () => {
  it('lists the packages of the code, of what the CSS takes in, and of the files it copies', async () => {
    await project(CLIENT);

    await buildClient();

    const notices = await readFile(path.join(root, 'dist', 'THIRD-PARTY-NOTICES.txt'), 'utf8');
    for (const name of ['alpha', 'beta', 'epsilon', 'gamma']) {
      expect(notices).toContain(`${name} 1.0.0 (MIT)\n\n--- LICENSE\n\nThe licence of ${name}`);
    }
    const assets = await readdir(path.join(root, 'dist', 'assets'));
    expect(assets.filter((file) => file.endsWith('.woff2'))).toHaveLength(1);
  });

  it('lists the packages of styles that chunks loaded later share, though no module names them', async () => {
    await project({
      ...CLIENT,
      'main.js':
        "import('./first.js').then((m) => m.first());\nimport('./second.js').then((m) => m.second());\n",
      'first.js':
        "import { shared } from './shared.js';\nexport const first = () => shared('first');\n",
      'second.js':
        "import { shared } from './shared.js';\nexport const second = () => shared('second');\n",
      'shared.js':
        "import './shared.css';\nexport const shared = (text) => console.log(text, document.title);\n",
      'shared.css': "@import 'zeta';\n.shared { color: green; }\n",
      ...packageFiles('zeta', { 'index.css': '.zeta { color: gray; }\n' }, { style: 'index.css' }),
    });

    await buildClient();

    const notices = await readFile(path.join(root, 'dist', 'THIRD-PARTY-NOTICES.txt'), 'utf8');
    expect(notices).toContain('zeta 1.0.0 (MIT)');
  });

  it('fails on a package without a licence text in CSS that a chunk loaded later holds alone', async () => {
    await project({
      ...CLIENT,
      'main.js': "import('./later.css');\nconsole.log(document.title);\n",
      'later.css': "@import 'nolic';\n.later { color: red; }\n",
      ...packageFiles(
        'nolic',
        { 'index.css': '.nolic { color: blue; }\n' },
        { licence: false, style: 'index.css' },
      ),
    });

    await expect(buildClient()).rejects.toThrow('No licence text for nolic@1.0.0');
  });

  it('refuses to write any constant in place of its module, which would leave the bundle unseen', async () => {
    await project(CLIENT);

    await expect(
      buildWith({ rolldownOptions: { optimization: { inlineConst: { mode: 'all' } } } }),
    ).rejects.toThrow('build.rolldownOptions.optimization.inlineConst writes any constant');
  });

  it('fails on a package without a licence text', async () => {
    await project({
      ...CLIENT,
      'main.js': "import 'delta';\n",
      ...packageFiles(
        'delta',
        { 'index.js': 'console.log(1);\n' },
        { licence: false, exports: './index.js' },
      ),
    });

    await expect(buildClient()).rejects.toThrow('No licence text for delta@1.0.0');
  });

  it('fails on a virtual module of no known package', async () => {
    await project({
      ...CLIENT,
      'main.js': "import thing from 'virtual:thing';\nconsole.log(thing());\n",
    });
    const virtualThing: Plugin = {
      name: 'test:virtual-thing',
      resolveId: (id) => (id === 'virtual:thing' ? '\0thing' : undefined),
      // Code that stays in the output, unlike a constant the bundler would write in its place.
      load: (id) =>
        id === '\0thing' ? 'export default () => document.title.split(" ").reverse();' : undefined,
    };

    await expect(buildClient(virtualThing)).rejects.toThrow('a virtual module of no known package');
  });

  it('fails on styles that another plugin makes of no file, such as a package’s', async () => {
    await project(CLIENT);
    const styles: Plugin = {
      name: 'test:styles',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'assets/extra.css',
          source: '.extra { color: green; }',
        });
      },
    };

    await expect(buildClient(styles)).rejects.toThrow('The web client ships assets/extra.css');
  });

  it('fails on a chunk that another plugin adds ready made, such as polyfills', async () => {
    await project(CLIENT);
    const polyfills: Plugin = {
      name: 'test:polyfills',
      generateBundle() {
        this.emitFile({
          type: 'prebuilt-chunk',
          fileName: 'assets/polyfills.js',
          code: 'globalThis.polyfilled = true;\n',
          exports: [],
        });
      },
    };

    await expect(buildClient(polyfills)).rejects.toThrow(
      'The web client ships assets/polyfills.js',
    );
  });

  it('fails on a script copied from public/', async () => {
    await project({ ...CLIENT, 'public/extra.js': 'console.log(1);\n' });

    await expect(buildClient()).rejects.toThrow('The web client ships extra.js');
  });

  it('fails on a worker, which Vite builds without the plugin', async () => {
    await project({
      ...CLIENT,
      'main.js': "new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });\n",
      'worker.js': "self.postMessage('hello');\n",
    });

    await expect(buildClient()).rejects.toThrow(/The web client ships assets\/worker-[\w-]+\.js/);
  });

  it('fails on what a later plugin writes once the bundle is written, such as a service worker', async () => {
    await project(CLIENT);
    const serviceWorker: Plugin = {
      name: 'test:service-worker',
      apply: 'build',
      enforce: 'post',
      async closeBundle() {
        await writeFile(path.join(root, 'dist', 'sw.js'), 'self.skipWaiting();\n');
      },
    };

    await expect(buildClient(serviceWorker)).rejects.toThrow('The web client ships sw.js');
  });
});
