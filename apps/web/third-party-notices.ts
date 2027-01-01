import { createRequire } from 'node:module';
import path from 'node:path';
import type { Plugin } from 'vite';
import {
  bundledPackages,
  cssImportsOf,
  filesOfModuleIds,
  NOTICES_FILE,
  noticesText,
  unlistedCodeIn,
} from '../../packaging/notices.ts';

/**
 * THIRD-PARTY-NOTICES.txt beside index.html: the licence texts of every package whose code the
 * build holds (#44), which the server serves with the web client. The build fails on a package
 * without one, and on code that reaches the output without the notices placing it.
 *
 * Keep it the last plugin: it checks the output once every other plugin has written to it.
 */
export function thirdPartyNotices(): Plugin {
  const vite = createRequire(import.meta.url).resolve('vite/package.json');
  // Code that the bundler writes in from a virtual module: Rolldown's runtime and Vite's preload
  // polyfill, whose licences go along with it too.
  const virtual = [
    ['\0rolldown/', createRequire(vite).resolve('rolldown/package.json')],
    ['\0vite/', vite],
  ] as const;
  let root = '';
  let outDir = '';
  // What the build made from files the notices place: the chunks, from their modules; and the
  // assets made from a file, such as a font it copied, or the styles of a chunk, whose CSS modules
  // and what they take in the notices place too. An asset of no file, which another plugin made,
  // is left out, and fails the build if it holds code.
  let listed = new Set<string>();
  // Where the build wrote its output, once it has.
  let written: string | undefined;
  return {
    name: 'motoservice:third-party-notices',
    apply: 'build',
    enforce: 'post',
    config(config) {
      // A package's file, such as an icon or a font, is always copied, and never written into the
      // code or the CSS as a data: URL, where the notices couldn't see where it came from.
      const own = config.build?.assetsInlineLimit;
      return {
        build: {
          assetsInlineLimit: (file: string, content: Buffer) =>
            /[\\/]node_modules[\\/]/.test(file)
              ? false
              : typeof own === 'function'
                ? own(file, content)
                : typeof own === 'number'
                  ? content.length < own
                  : undefined,
        },
      };
    },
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
          .filter((output) => output.type === 'chunk' || output.originalFileNames.length > 0)
          .map((output) => output.fileName),
      );
    },
    writeBundle(options) {
      written = options.dir ?? outDir;
    },
    // After every other plugin's last word, such as a service worker that a PWA plugin writes.
    closeBundle: {
      order: 'post',
      async handler() {
        if (written === undefined) return;
        const unlisted = await unlistedCodeIn(written, listed);
        if (unlisted.length > 0) {
          throw new Error(
            `The web client ships ${unlisted.join(', ')}, whose licences the notices can't tell: have thirdPartyNotices (apps/web/third-party-notices.ts) place where they come from`,
          );
        }
      },
    },
  };
}
