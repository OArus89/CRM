import * as esbuild from 'esbuild';
import { cp, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { bundledPackages, NOTICES_FILE, noticesText } from './notices.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
/** esbuild's own package: the helpers it writes into a bundle, such as __commonJS, are its code. */
const ESBUILD = createRequire(import.meta.url).resolve('esbuild/package.json');

// CommonJS dependencies inside an ES module bundle still call require() for Node built-ins.
const REQUIRE_SHIM = [
  "import { createRequire as __motoserviceCreateRequire } from 'node:module';",
  'const require = __motoserviceCreateRequire(import.meta.url);',
].join('\n');

const COMMON: esbuild.BuildOptions = {
  // What the metafile's inputs are relative to.
  absWorkingDir: ROOT,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node26',
  banner: { js: REQUIRE_SHIM },
  sourcemap: 'linked',
  // The legal comments in the bundled code, such as a vendored file's own notice, in
  // <outfile>.LEGAL.txt. The packages' licence texts are in THIRD-PARTY-NOTICES.txt (notices.ts).
  legalComments: 'linked',
  logLevel: 'warning',
};

/**
 * The server for PLATFORM, such as linux-x64, with `version` built in, in BUNDLE_DIR: server/main.mjs
 * holds the server and all its JavaScript dependencies, and beside it is better-sqlite3's prebuilt
 * binary for PLATFORM, and THIRD-PARTY-NOTICES.txt with the licence texts of every package whose
 * code either holds (#44). The migrations go to migrations/, the place packages/db expects them
 * relative to its code (MIGRATIONS_DIR).
 */
export async function bundleServer(
  bundleDir: string,
  version: string,
  platform: string,
): Promise<void> {
  const result = await esbuild.build({
    ...COMMON,
    metafile: true,
    entryPoints: [path.join(ROOT, 'apps/server/src/main.ts')],
    outfile: path.join(bundleDir, 'server', 'main.mjs'),
    define: { __MOTOSERVICE_VERSION__: JSON.stringify(version) },
    plugins: [sqliteFor(platform)],
    // The binary goes beside main.mjs, which loads it by a path relative to itself.
    loader: { '.node': 'copy' },
  });
  await writeFile(
    path.join(bundleDir, 'server', NOTICES_FILE),
    noticesText('the server', await bundledPackages([...inputsOf(result.metafile), ESBUILD])),
  );
  await cp(path.join(ROOT, 'packages/db/migrations'), path.join(bundleDir, 'migrations'), {
    recursive: true,
  });
}

/**
 * better-sqlite3 finds its binary at run time, by a path esbuild can't follow. Each platform's entry
 * point, such as `better-sqlite3/linux-x64`, names its binary outright instead.
 */
function sqliteFor(platform: string): esbuild.Plugin {
  return {
    name: 'better-sqlite3-for-platform',
    setup(build) {
      build.onResolve({ filter: /^better-sqlite3$/ }, (args) =>
        build.resolve(`better-sqlite3/${platform}`, {
          kind: args.kind,
          resolveDir: args.resolveDir,
        }),
      );
    },
  };
}

/** The launcher, which has no dependencies, in one ES module. */
export async function bundleLauncher(outfile: string): Promise<void> {
  const result = await esbuild.build({
    ...COMMON,
    metafile: true,
    entryPoints: [path.join(ROOT, 'apps/launcher/src/main.ts')],
    outfile,
  });
  // It ships no licence texts, so it may hold no third-party code. Nor does esbuild write any of its
  // helpers into code like the launcher's, which has no CommonJS to load.
  const packages = await bundledPackages(inputsOf(result.metafile));
  if (packages.length > 0) {
    throw new Error(
      `The launcher bundles ${packages.map((pkg) => pkg.name).join(', ')}, whose licence texts it doesn't ship`,
    );
  }
}

/** The files a build took in, which its metafile names relative to ROOT. */
function inputsOf(metafile: esbuild.Metafile): string[] {
  return Object.keys(metafile.inputs).map((input) => path.resolve(ROOT, input));
}
