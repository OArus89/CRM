import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bundledPackages, noticesText, type BundledPackage } from './notices.ts';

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
      'supplied/epsilon/LICENSE': 'Epsilon, as its author publishes it',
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
      'supplied/@scope/zeta/LICENSE': 'Zeta',
      'supplied/eta/COPYING.txt': 'Eta',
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
      'supplied/theta/LICENSE': 'Theta, supplied before it published one',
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
