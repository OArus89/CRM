import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import {
  bundledPackages,
  cssImportsOf,
  filesOfModuleIds,
  NOTICES_FILE,
  noticesText,
  unlistedCodeIn,
} from '../../packaging/notices.ts';

// `pnpm dev` runs this dev server next to the API server and sends /api to it, using the
// same MOTOSERVICE_* settings as the server.
const listen = process.env.MOTOSERVICE_LISTEN || undefined;
const apiHost = listen === undefined ? 'localhost' : listen.includes(':') ? `[${listen}]` : listen;
const apiPort = process.env.MOTOSERVICE_HTTPS_PORT || '8443';

/**
 * THIRD-PARTY-NOTICES.txt beside index.html: the licence texts of every package whose code the
 * build holds (#44), which the server serves with the web client. The build fails on a package
 * without one, and on code that reaches the output without the notices seeing it.
 */
function thirdPartyNotices(): Plugin {
  const vite = createRequire(import.meta.url).resolve('vite/package.json');
  // Code that the bundler writes in from a virtual module: Rolldown's runtime and Vite's preload
  // polyfill, whose licences go along with it too.
  const virtual = [
    ['\0rolldown/', createRequire(vite).resolve('rolldown/package.json')],
    ['\0vite/', vite],
  ] as const;
  let root = '';
  let outDir = '';
  // What the build made from files the notices place: the chunks, from their modules; the styles,
  // from what their CSS takes in; and the assets copied from a file, such as a font.
  let listed = new Set<string>();
  return {
    name: 'motoservice:third-party-notices',
    apply: 'build',
    configResolved(config) {
      root = config.root;
      outDir = path.resolve(config.root, config.build.outDir);
    },
    async generateBundle(_options, bundle) {
      const outputs = Object.values(bundle);
      const modules = filesOfModuleIds(
        outputs.flatMap((output) => (output.type === 'chunk' ? output.moduleIds : [])),
        virtual,
      );
      // The files an asset was copied from, which the bundler names relative to the root.
      const copied = outputs.flatMap((output) =>
        output.type === 'asset'
          ? output.originalFileNames.map((file) => path.resolve(root, file))
          : [],
      );
      // What the CSS takes in, such as Tailwind's own styles, which the bundler never sees.
      const packages = await bundledPackages([
        ...modules,
        ...(await cssImportsOf(modules)),
        ...copied,
      ]);
      this.emitFile({
        type: 'asset',
        fileName: NOTICES_FILE,
        source: noticesText('the web client', packages),
      });
      listed = new Set(
        outputs
          .filter(
            (output) =>
              output.type === 'chunk' ||
              output.fileName.endsWith('.css') ||
              output.originalFileNames.length > 0,
          )
          .map((output) => output.fileName),
      );
    },
    async writeBundle(options) {
      const unlisted = await unlistedCodeIn(options.dir ?? outDir, listed);
      if (unlisted.length > 0) {
        throw new Error(
          `The web client ships ${unlisted.join(', ')}, whose licences the notices can't tell: have thirdPartyNotices (vite.config.ts) list where they come from`,
        );
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), thirdPartyNotices()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: `https://${apiHost}:${apiPort}`,
        // Development only. The server creates its development CA on first start, after this
        // config is loaded, so the proxy can't pin it. Production has no proxy.
        secure: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
