import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { bundledPackages, NOTICES_FILE, noticesText } from '../../packaging/notices.ts';

// `pnpm dev` runs this dev server next to the API server and sends /api to it, using the
// same MOTOSERVICE_* settings as the server.
const listen = process.env.MOTOSERVICE_LISTEN || undefined;
const apiHost = listen === undefined ? 'localhost' : listen.includes(':') ? `[${listen}]` : listen;
const apiPort = process.env.MOTOSERVICE_HTTPS_PORT || '8443';

/**
 * THIRD-PARTY-NOTICES.txt beside index.html: the licence texts of every package whose code the
 * build holds (#44), which the server serves with the web client. The build fails on a package
 * without one.
 */
function thirdPartyNotices(): Plugin {
  const vite = createRequire(import.meta.url).resolve('vite/package.json');
  // Code that the bundler writes in from a virtual module: Rolldown's runtime and Vite's preload
  // polyfill, whose licences go along with it too.
  const virtual: readonly (readonly [string, string])[] = [
    ['\0rolldown/', createRequire(vite).resolve('rolldown/package.json')],
    ['\0vite/', vite],
  ];
  // A module's ID is its file's path, with a query after it for some, or a virtual module's name,
  // which starts with a NUL.
  const sourceOf = (id: string): string => {
    if (!id.startsWith('\0')) return id.replace(/\?.*$/s, '');
    const source = virtual.find(([prefix]) => id.startsWith(prefix));
    if (source === undefined) {
      throw new Error(
        `The web client holds ${JSON.stringify(id)}, a virtual module of no known package: name its package in thirdPartyNotices (vite.config.ts)`,
      );
    }
    return source[1];
  };
  return {
    name: 'motoservice:third-party-notices',
    apply: 'build',
    async generateBundle(_options, bundle) {
      const modules = Object.values(bundle).flatMap((output) =>
        output.type === 'chunk' ? output.moduleIds.map(sourceOf) : [],
      );
      // Tailwind's own CSS, which its plugin copies in without the bundler seeing it as a module.
      const css = path.join(import.meta.dirname, 'node_modules', 'tailwindcss', 'package.json');
      this.emitFile({
        type: 'asset',
        fileName: NOTICES_FILE,
        source: noticesText('the web client', await bundledPackages([...modules, css])),
      });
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
