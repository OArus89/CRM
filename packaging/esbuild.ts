import * as esbuild from 'esbuild';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

// CommonJS dependencies inside an ES module bundle still call require() for Node built-ins.
const REQUIRE_SHIM = [
  "import { createRequire as __motoserviceCreateRequire } from 'node:module';",
  'const require = __motoserviceCreateRequire(import.meta.url);',
].join('\n');

const COMMON: esbuild.BuildOptions = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node26',
  banner: { js: REQUIRE_SHIM },
  sourcemap: 'linked',
  // The licence texts of the bundled packages, in <outfile>.LEGAL.txt.
  legalComments: 'linked',
  logLevel: 'warning',
};

/** The server and all its dependencies in one ES module, with `version` built in. */
export async function bundleServer(outfile: string, version: string): Promise<void> {
  await esbuild.build({
    ...COMMON,
    entryPoints: [path.join(ROOT, 'apps/server/src/main.ts')],
    outfile,
    define: { __MOTOSERVICE_VERSION__: JSON.stringify(version) },
  });
}

/** The launcher, which has no dependencies, in one ES module. */
export async function bundleLauncher(outfile: string): Promise<void> {
  await esbuild.build({
    ...COMMON,
    entryPoints: [path.join(ROOT, 'apps/launcher/src/main.ts')],
    outfile,
  });
}
