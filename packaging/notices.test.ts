import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bundledPackages,
  cssImportsOf,
  filesOfMetafile,
  filesOfModuleIds,
  noticesText,
  ownCodeOnly,
  unlistedCodeIn,
  type BundledPackage,
} from './notices.ts';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-notices-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Writes FILES (path: text) under the temporary folder, and gives back the absolute path of each. */
async function tree(files: Record<string, string>): Promise<Record<string, string>> {
  const written: Record<string, string> = {};
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, ...name.split('/'));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
    written[name] = file;
  }
  return written;
}

function manifest(fields: Record<string, unknown>): string {
  return JSON.stringify(fields);
}

describe('bundledPackages', () => {
  it('finds the package of each bundled file, with its licence and notice files', async () => {
    const files = await tree({
      // pnpm's layout, with a nested package.json that names no package.
      'node_modules/.pnpm/alpha@1.2.0/node_modules/alpha/package.json': manifest({
        name: 'alpha',
        version: '1.2.0',
        license: 'MIT',
      }),
      'node_modules/.pnpm/alpha@1.2.0/node_modules/alpha/LICENSE': 'MIT License\r\n\r\nAlpha\r\n',
      'node_modules/.pnpm/alpha@1.2.0/node_modules/alpha/lib/package.json': '{"type":"module"}',
      'node_modules/.pnpm/alpha@1.2.0/node_modules/alpha/lib/index.js': '',
      // A scoped package with the older way to declare its licence, and a NOTICE file.
      'node_modules/@scope/beta/package.json': manifest({
        name: '@scope/beta',
        version: '0.3.0',
        license: { type: 'Apache-2.0' },
      }),
      'node_modules/@scope/beta/LICENCE.md': '\uFEFFApache License',
      'node_modules/@scope/beta/NOTICE': 'Beta\n',
      'node_modules/@scope/beta/THIRD-PARTY-LICENSE': 'What Beta holds of others',
      'node_modules/@scope/beta/README.md': 'Not a licence',
      'node_modules/@scope/beta/dist/beta.js': '',
      // Our own code.
      'packages/domain/src/money.ts': '',
    });

    const packages = await bundledPackages([
      files['node_modules/.pnpm/alpha@1.2.0/node_modules/alpha/lib/index.js']!,
      files['node_modules/@scope/beta/dist/beta.js']!,
      files['packages/domain/src/money.ts']!,
    ]);

    expect(packages).toEqual([
      {
        name: '@scope/beta',
        version: '0.3.0',
        license: 'Apache-2.0',
        texts: [
          { file: 'LICENCE.md', text: 'Apache License' },
          { file: 'NOTICE', text: 'Beta' },
          { file: 'THIRD-PARTY-LICENSE', text: 'What Beta holds of others' },
        ],
      },
      {
        name: 'alpha',
        version: '1.2.0',
        license: 'MIT',
        texts: [{ file: 'LICENSE', text: 'MIT License\n\nAlpha' }],
      },
    ]);
  });

  it('takes paths with forward slashes, as Vite gives them, and the old ways to declare a licence', async () => {
    const files = await tree({
      'node_modules/gamma/package.json': manifest({
        name: 'gamma',
        version: '2.0.0',
        licenses: [{ type: 'MIT' }, { type: 'GPL-2.0' }],
      }),
      'node_modules/gamma/license': 'Gamma',
      'node_modules/gamma/index.js': '',
    });

    const packages = await bundledPackages([
      files['node_modules/gamma/index.js']!.split(path.sep).join('/'),
    ]);

    expect(packages).toEqual([
      {
        name: 'gamma',
        version: '2.0.0',
        license: 'MIT OR GPL-2.0',
        texts: [{ file: 'license', text: 'Gamma' }],
      },
    ]);
  });

  it('lists a version once, wherever pnpm keeps copies of it', async () => {
    const files = await tree({
      'node_modules/.pnpm/delta@1.0.0_react@19/node_modules/delta/package.json': manifest({
        name: 'delta',
        version: '1.0.0',
        license: 'ISC',
      }),
      'node_modules/.pnpm/delta@1.0.0_react@19/node_modules/delta/LICENSE': 'Delta',
      'node_modules/.pnpm/delta@1.0.0_react@19/node_modules/delta/index.js': '',
      'node_modules/.pnpm/delta@1.0.0_react@18/node_modules/delta/package.json': manifest({
        name: 'delta',
        version: '1.0.0',
        license: 'ISC',
      }),
      'node_modules/.pnpm/delta@1.0.0_react@18/node_modules/delta/LICENSE': 'Delta',
      'node_modules/.pnpm/delta@1.0.0_react@18/node_modules/delta/index.js': '',
      'node_modules/.pnpm/delta@2.0.0/node_modules/delta/package.json': manifest({
        name: 'delta',
        version: '2.0.0',
        license: 'ISC',
      }),
      'node_modules/.pnpm/delta@2.0.0/node_modules/delta/LICENSE': 'Delta 2',
      'node_modules/.pnpm/delta@2.0.0/node_modules/delta/index.js': '',
    });

    const packages = await bundledPackages(
      Object.entries(files)
        .filter(([name]) => name.endsWith('index.js'))
        .map(([, file]) => file),
    );

    expect(packages.map((pkg) => `${pkg.name}@${pkg.version}`)).toEqual([
      'delta@1.0.0',
      'delta@2.0.0',
    ]);
  });

  it('takes the text supplied for a package that ships none, and fails, naming them all, without one', async () => {
    const files = await tree({
      'node_modules/epsilon/package.json': manifest({
        name: 'epsilon',
        version: '1.0.0',
        license: 'MIT',
      }),
      'node_modules/epsilon/index.js': '',
      'node_modules/@scope/zeta/package.json': manifest({ name: '@scope/zeta', version: '1.0.0' }),
      'node_modules/@scope/zeta/index.js': '',
      'node_modules/eta/package.json': manifest({ name: 'eta', version: '1.0.0', license: 'MIT' }),
      'node_modules/eta/index.js': '',
      'supplied/epsilon@1.0.0/LICENSE': 'Epsilon, as its author publishes it',
    });
    const modules = [
      files['node_modules/epsilon/index.js']!,
      files['node_modules/@scope/zeta/index.js']!,
      files['node_modules/eta/index.js']!,
    ];
    const supplied = path.join(dir, 'supplied');

    await expect(bundledPackages(modules, supplied)).rejects.toThrow(
      'No licence text for @scope/zeta@1.0.0, eta@1.0.0: add each',
    );

    await tree({
      'supplied/@scope/zeta@1.0.0/LICENSE': 'Zeta',
      'supplied/eta@1.0.0/COPYING.txt': 'Eta',
    });
    expect(await bundledPackages(modules, supplied)).toEqual([
      {
        name: '@scope/zeta',
        version: '1.0.0',
        license: 'no licence declared',
        texts: [{ file: 'LICENSE', text: 'Zeta' }],
      },
      {
        name: 'epsilon',
        version: '1.0.0',
        license: 'MIT',
        texts: [{ file: 'LICENSE', text: 'Epsilon, as its author publishes it' }],
      },
      {
        name: 'eta',
        version: '1.0.0',
        license: 'MIT',
        texts: [{ file: 'COPYING.txt', text: 'Eta' }],
      },
    ]);
  });

  it('prefers the package’s own text to a supplied one', async () => {
    const files = await tree({
      'node_modules/theta/package.json': manifest({
        name: 'theta',
        version: '1.0.0',
        license: 'MIT',
      }),
      'node_modules/theta/LICENSE': 'Theta, as published',
      'node_modules/theta/index.js': '',
      'supplied/theta@1.0.0/LICENSE': 'Theta, supplied before it published one',
    });

    const packages = await bundledPackages(
      [files['node_modules/theta/index.js']!],
      path.join(dir, 'supplied'),
    );

    expect(packages[0]?.texts).toEqual([{ file: 'LICENSE', text: 'Theta, as published' }]);
  });

  it('fails on a package folder without a package.json', async () => {
    const files = await tree({ 'node_modules/iota/index.js': '' });

    await expect(bundledPackages([files['node_modules/iota/index.js']!])).rejects.toThrow(
      'of a package with bundled code, can’t be read'.replace('’', "'"),
    );
  });

  it('finds nothing in a bundle of our own code only', async () => {
    const files = await tree({ 'apps/launcher/src/main.ts': '' });

    expect(await bundledPackages([files['apps/launcher/src/main.ts']!])).toEqual([]);
  });
});

describe('notice files', () => {
  it('counts a notice alone as no licence, and adds the package’s notices to a supplied licence', async () => {
    const files = await tree({
      'node_modules/kappa/package.json': manifest({
        name: 'kappa',
        version: '1.0.0',
        license: 'Apache-2.0',
      }),
      'node_modules/kappa/NOTICE': 'Kappa',
      'node_modules/kappa/CopyrightNotice.txt': 'Copyright Kappa',
      'node_modules/kappa/ThirdPartyNoticeText.txt': 'What Kappa holds of others',
      // Code and data, whatever their names.
      'node_modules/kappa/notices.js': '',
      'node_modules/kappa/license-list.json': '[]',
      'node_modules/kappa/index.js': '',
      // A folder, whatever its name.
      'node_modules/kappa/third_party/README': '',
    });
    const modules = [files['node_modules/kappa/index.js']!];
    const supplied = path.join(dir, 'supplied');

    await expect(bundledPackages(modules, supplied)).rejects.toThrow(
      'No licence text for kappa@1.0.0',
    );

    // Supplied for another version, which may have other terms.
    await tree({ 'supplied/kappa@0.9.0/LICENSE': 'Apache License' });
    await expect(bundledPackages(modules, supplied)).rejects.toThrow(
      'No licence text for kappa@1.0.0',
    );

    await tree({ 'supplied/kappa@1.0.0/LICENSE': 'Apache License' });
    expect((await bundledPackages(modules, supplied))[0]?.texts).toEqual([
      { file: 'LICENSE', text: 'Apache License' },
      { file: 'CopyrightNotice.txt', text: 'Copyright Kappa' },
      { file: 'NOTICE', text: 'Kappa' },
      { file: 'ThirdPartyNoticeText.txt', text: 'What Kappa holds of others' },
    ]);
  });
});

describe('font licences', () => {
  it('takes a font’s OFL.txt as its licence', async () => {
    const files = await tree({
      'node_modules/nu-font/package.json': manifest({
        name: 'nu-font',
        version: '5.0.0',
        license: 'OFL-1.1',
      }),
      'node_modules/nu-font/OFL.txt': 'SIL Open Font License',
      'node_modules/nu-font/files/nu.woff2': '',
    });

    expect(
      (
        await bundledPackages(
          [files['node_modules/nu-font/files/nu.woff2']!],
          path.join(dir, 'none'),
        )
      )[0]?.texts,
    ).toEqual([{ file: 'OFL.txt', text: 'SIL Open Font License' }]);
  });
});

describe('ownCodeOnly', () => {
  it('passes our own code, and fails on any package, with a licence text or without', () => {
    const main = path.join(dir, 'apps', 'launcher', 'src', 'main.ts');
    const inPackage = (...folders: string[]) =>
      path.join(dir, 'node_modules', ...folders, 'index.js');

    expect(() => ownCodeOnly('The launcher', [main])).not.toThrow();
    expect(() =>
      ownCodeOnly('The launcher', [
        main,
        inPackage('lambda'),
        inPackage('@scope', 'mu'),
        inPackage('lambda'),
      ]),
    ).toThrow('The launcher bundles @scope/mu, lambda, and may bundle no third-party code');
  });
});

describe('filesOfMetafile', () => {
  it('resolves the inputs against the root, and fails on one from a plugin’s namespace', () => {
    const root = path.join(dir, 'repo');

    expect(
      filesOfMetafile(
        ['apps/server/src/main.ts', 'node_modules/.pnpm/mu@1.0.0/node_modules/mu/index.js'],
        root,
      ),
    ).toEqual([
      path.join(root, 'apps', 'server', 'src', 'main.ts'),
      path.join(root, 'node_modules', '.pnpm', 'mu@1.0.0', 'node_modules', 'mu', 'index.js'),
    ]);
    // A file on another drive, which esbuild names by its absolute path: no namespace.
    expect(() => filesOfMetafile(['C:/elsewhere/index.js'], root)).not.toThrow();
    expect(() => filesOfMetafile(['virtual:config'], root)).toThrow(
      "esbuild took in virtual:config, from a plugin's namespace",
    );
  });
});

describe('filesOfModuleIds', () => {
  const virtual = [
    ['\0rolldown/', '/store/rolldown/package.json'],
    ['\0vite/', '/store/vite/package.json'],
  ] as const;

  it('drops queries, and maps virtual modules to their packages', () => {
    const react = path.join(dir, 'web', 'node_modules', 'react', 'index.js');
    const styles = path.join(dir, 'web', 'src', 'styles.css');

    expect(
      filesOfModuleIds(
        [
          `${react}?commonjs-es-import`,
          styles,
          '\0rolldown/runtime.js',
          '\0vite/modulepreload-polyfill.js',
        ],
        virtual,
      ),
    ).toEqual([react, styles, '/store/rolldown/package.json', '/store/vite/package.json']);
  });

  it('fails on a module that is no file, with no NUL to mark it virtual', () => {
    expect(() => filesOfModuleIds(['virtual:thing'], virtual)).toThrow(
      "a module of no file, whose code the notices can't place",
    );
  });

  it('fails on a virtual module of no known package', () => {
    expect(() => filesOfModuleIds(['\0commonjsHelpers.js'], virtual)).toThrow(
      'a virtual module of no known package',
    );
  });
});

describe('cssImportsOf', () => {
  it('finds the packages that CSS takes in, following our CSS, the workspace’s and the packages’', async () => {
    const files = await tree({
      'apps/web/src/styles.css': [
        "/* @import 'commented-out'; */",
        "@import 'tailwindcss' source(none);",
        "@import '@motoservice/ui/theme.css';",
        "@import './local.css';",
        "@plugin '@tailwindcss/typography';",
        "@import url('https://fonts.example.com/inter.css');",
        // @apply can copy what it defines.
        "@reference 'ref-utilities';",
      ].join('\n'),
      'apps/web/node_modules/ref-utilities/package.json': manifest({
        name: 'ref-utilities',
        version: '1.0.0',
        style: 'utilities.css',
      }),
      'apps/web/node_modules/ref-utilities/utilities.css': '',
      'apps/web/src/local.css':
        '@import url("tw-animate-css");\n@import url(./more.css) layer(base);',
      'apps/web/src/more.css': "@import 'plain-css/theme.css' supports(display: grid);",
      'apps/web/node_modules/plain-css/package.json': manifest({
        name: 'plain-css',
        version: '1.0.0',
      }),
      'apps/web/node_modules/plain-css/theme.css': "@import 'index-only';",
      // No style field and no exports: Tailwind takes its index.css.
      'apps/web/node_modules/index-only/package.json': manifest({
        name: 'index-only',
        version: '1.0.0',
        main: 'index.js',
      }),
      'apps/web/node_modules/index-only/index.css': '',
      'apps/web/node_modules/tailwindcss/package.json': manifest({
        name: 'tailwindcss',
        version: '4.0.0',
        style: 'index.css',
      }),
      'apps/web/node_modules/tailwindcss/index.css': "@import './preflight.css';",
      'apps/web/node_modules/tailwindcss/preflight.css': '',
      'apps/web/node_modules/@tailwindcss/typography/package.json': manifest({
        name: '@tailwindcss/typography',
        version: '0.5.0',
      }),
      'node_modules/tw-animate-css/package.json': manifest({
        name: 'tw-animate-css',
        version: '1.0.0',
        exports: { '.': { style: './dist/tw-animate.css' } },
      }),
      'node_modules/tw-animate-css/dist/tw-animate.css': "@import 'animate-base';",
      'node_modules/animate-base/package.json': manifest({
        name: 'animate-base',
        version: '1.0.0',
      }),
      'node_modules/animate-base/index.css': '',
      // A package of the workspace, linked in as pnpm links it, whose CSS takes in another one.
      'packages/ui/package.json': manifest({
        name: '@motoservice/ui',
        exports: { './theme.css': './src/theme.css' },
      }),
      'packages/ui/src/theme.css': "@import 'lean-font/index.css';",
      'packages/ui/node_modules/lean-font/package.json': manifest({
        name: 'lean-font',
        version: '2.0.0',
      }),
      'packages/ui/node_modules/lean-font/index.css': '',
    });
    await mkdir(path.join(dir, 'apps', 'web', 'node_modules', '@motoservice'));
    await symlink(
      path.join(dir, 'packages', 'ui'),
      path.join(dir, 'apps', 'web', 'node_modules', '@motoservice', 'ui'),
      'junction',
    );
    const manifestIn = async (...folders: string[]) =>
      path.join(await realpath(path.join(dir, ...folders)), 'package.json');

    const found = await cssImportsOf([
      files['apps/web/src/styles.css']!,
      // Not CSS, so not read.
      path.join(dir, 'apps', 'web', 'src', 'main.tsx'),
    ]);

    expect(found).toEqual(
      [
        await manifestIn('apps', 'web', 'node_modules', 'tailwindcss'),
        await manifestIn('apps', 'web', 'node_modules', '@tailwindcss', 'typography'),
        await manifestIn('node_modules', 'tw-animate-css'),
        await manifestIn('node_modules', 'animate-base'),
        await manifestIn('apps', 'web', 'node_modules', 'plain-css'),
        await manifestIn('apps', 'web', 'node_modules', 'index-only'),
        await manifestIn('apps', 'web', 'node_modules', 'ref-utilities'),
        await manifestIn('packages', 'ui', 'node_modules', 'lean-font'),
      ].sort(),
    );
  });

  it('looks for a file beside first, as Tailwind and Vite do: NAME, NAME.css, then NAME/index.css', async () => {
    const files = await tree({
      'src/styles.css': [
        "@import './fonts';",
        "@import './theme';",
        // Beside it, though a package has the name too.
        "@import 'shared.css';",
        "@import '//cdn.example.com/x.css';",
      ].join('\n'),
      'src/fonts.css': "@import 'font-a';",
      'src/theme/index.css': "@import 'font-b';",
      'src/shared.css': "@import 'font-c';",
      'node_modules/shared.css/package.json': manifest({ name: 'shared.css', version: '1.0.0' }),
      'node_modules/shared.css/index.css': '',
      ...Object.fromEntries(
        ['font-a', 'font-b', 'font-c'].flatMap((name) => [
          [`node_modules/${name}/package.json`, manifest({ name, version: '1.0.0' })],
          [`node_modules/${name}/index.css`, ''],
        ]),
      ),
    });
    const manifestOf = async (name: string) =>
      path.join(await realpath(path.join(dir, 'node_modules', name)), 'package.json');

    expect(await cssImportsOf([files['src/styles.css']!])).toEqual(
      [await manifestOf('font-a'), await manifestOf('font-b'), await manifestOf('font-c')].sort(),
    );
  });

  it('counts a plugin that a package’s CSS names by a path as that package’s, and finds a package’s folder as any other', async () => {
    const files = await tree({
      'src/styles.css': "@import 'plug-pkg';\n@import 'theme-pkg/themes/dark';",
      'node_modules/plug-pkg/package.json': manifest({
        name: 'plug-pkg',
        version: '1.0.0',
        style: 'index.css',
      }),
      'node_modules/plug-pkg/index.css': "@plugin './plugin.js';",
      'node_modules/plug-pkg/plugin.js': '',
      'node_modules/theme-pkg/package.json': manifest({ name: 'theme-pkg', version: '1.0.0' }),
      'node_modules/theme-pkg/themes/dark/index.css': "@import 'deep-pkg';",
      'node_modules/deep-pkg/package.json': manifest({ name: 'deep-pkg', version: '1.0.0' }),
      'node_modules/deep-pkg/index.css': '',
    });
    const manifestOf = async (name: string) =>
      path.join(await realpath(path.join(dir, 'node_modules', name)), 'package.json');

    expect(await cssImportsOf([files['src/styles.css']!])).toEqual(
      [
        await manifestOf('deep-pkg'),
        await manifestOf('plug-pkg'),
        await manifestOf('theme-pkg'),
      ].sort(),
    );
  });

  it('fails on an import that no node_modules folder holds', async () => {
    const files = await tree({ 'src/styles.css': "@import 'missing-package';" });

    await expect(cssImportsOf([files['src/styles.css']!])).rejects.toThrow(
      'imports missing-package, which no node_modules folder above it holds',
    );
  });

  it('fails on a package whose CSS it can’t find', async () => {
    const files = await tree({
      'src/styles.css': "@import 'no-css';",
      'node_modules/no-css/package.json': manifest({ name: 'no-css', version: '1.0.0' }),
      'node_modules/no-css/index.js': '',
    });

    await expect(cssImportsOf([files['src/styles.css']!])).rejects.toThrow(
      "whose CSS the notices can't find",
    );
  });

  it.each([
    ["@config '../tailwind.config.js';", 'a JavaScript config can bring plugins in unseen'],
    ["@plugin './my-plugin.js';", 'a plugin of our own can bring packages in unseen'],
    ["@plugin '@motoservice/tw-plugin';", 'a plugin of our own can bring packages in unseen'],
    ["@import '/src/theme.css';", 'take a file in by a path relative to this one'],
    ["@import './missing';", 'no such file'],
    ['@import theme.css;', 'it names nothing they can read'],
  ])('fails on %s, which it can’t follow: %s', async (rule, reason) => {
    const files = await tree({
      'src/styles.css': rule,
      // A package of the workspace, linked in as pnpm links it.
      'packages/tw-plugin/package.json': manifest({ name: '@motoservice/tw-plugin' }),
      'packages/tw-plugin/index.js': '',
    });
    await mkdir(path.join(dir, 'node_modules', '@motoservice'), { recursive: true });
    await symlink(
      path.join(dir, 'packages', 'tw-plugin'),
      path.join(dir, 'node_modules', '@motoservice', 'tw-plugin'),
      'junction',
    );

    await expect(cssImportsOf([files['src/styles.css']!])).rejects.toThrow(
      `which the notices can't follow: ${reason}`,
    );
  });
});

describe('unlistedCodeIn', () => {
  it('names the code, styles and fonts in the output that the build didn’t list', async () => {
    await tree({
      'dist/index.html': '',
      'dist/favicon.svg': '',
      'dist/THIRD-PARTY-NOTICES.txt': '',
      'dist/assets/index-1.js': '',
      'dist/assets/index-2.css': '',
      'dist/sw.js': '',
      'dist/assets/worker-3.js': '',
      'dist/fonts/inter.woff2': '',
      'dist/vendor/x.css': '',
    });

    expect(
      await unlistedCodeIn(
        path.join(dir, 'dist'),
        new Set(['assets/index-1.js', 'assets/index-2.css']),
      ),
    ).toEqual(['assets/worker-3.js', 'fonts/inter.woff2', 'sw.js', 'vendor/x.css']);
  });
});

describe('noticesText', () => {
  it('gives each package its heading and its texts', () => {
    const packages: BundledPackage[] = [
      {
        name: 'alpha',
        version: '1.2.0',
        license: 'MIT',
        texts: [{ file: 'LICENSE', text: 'Alpha' }],
      },
      {
        name: 'beta',
        version: '0.3.0',
        license: 'Apache-2.0',
        texts: [
          { file: 'LICENSE', text: 'Apache License' },
          { file: 'NOTICE', text: 'Beta' },
        ],
      },
    ];
    const rule = '='.repeat(78);

    expect(noticesText('the server', packages)).toBe(
      [
        'MotoService CRM: the third-party software in the server, with the licence texts that go along with it.',
        '',
        rule,
        '',
        'alpha 1.2.0 (MIT)',
        '',
        '--- LICENSE',
        '',
        'Alpha',
        '',
        rule,
        '',
        'beta 0.3.0 (Apache-2.0)',
        '',
        '--- LICENSE',
        '',
        'Apache License',
        '',
        '--- NOTICE',
        '',
        'Beta',
        '',
      ].join('\n'),
    );
  });
});
