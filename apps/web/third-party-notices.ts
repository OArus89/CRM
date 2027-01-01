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
  // The modules of every chunk, as it was rendered. Vite deletes some chunks before this plugin's
  // generateBundle, such as one that held only CSS, whose modules the notices place all the same.
  const modules = new Set<string>();
  // The styles that Vite made of the chunks' CSS, as each chunk named them when it was rendered,
  // those of a chunk it later deleted included.
  const styles = new Set<string>();
  // The chunks rendered from modules, by the name they had then: a chunk that a plugin adds ready
  // made, such as a legacy plugin's polyfills, has none, and counts as placed by nothing.
  const rendered = new Set<string>();
  // What the build made from files the notices place: the chunks rendered from modules; the
  // styles of the chunks, from their CSS modules and what those take in; and the assets made from a
  // file, such as a font it copied. A chunk or an asset that another plugin made of no file is
  // left out, and fails the build if it holds code.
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
      // Written in place of the code of its module, which then leaves the bundle, any constant of
      // a package, such as an icon's path, would ship unseen. Rolldown's default, 'smart', writes in
      // only constants too small to hold anyone's work.
      const inline = config.build.rolldownOptions.optimization?.inlineConst;
      if (inline === true || (typeof inline === 'object' && inline.mode === 'all')) {
        throw new Error(
          "build.rolldownOptions.optimization.inlineConst writes any constant in place of its module, whose package the notices then can't see: leave it to Rolldown's default",
        );
      }
    },
    renderStart() {
      modules.clear();
      styles.clear();
      rendered.clear();
    },
    renderChunk(_code, chunk) {
      rendered.add(chunk.fileName);
      for (const id of chunk.moduleIds) modules.add(id);
      for (const file of chunk.viteMetadata?.importedCss ?? []) styles.add(file);
      return null;
    },
    async generateBundle(_options, bundle) {
      const outputs = Object.values(bundle);
      const files = filesOfModuleIds(modules, virtual);
      // The files an asset was copied from, which the bundler names relative to the root.
      const copied = outputs.flatMap((output) =>
        output.type === 'asset'
          ? output.originalFileNames.map((file) => path.resolve(root, file))
          : [],
      );
      // What the CSS takes in, such as Tailwind's own styles, which the bundler never sees.
      const packages = await bundledPackages([...files, ...(await cssImportsOf(files)), ...copied]);
      this.emitFile({
        type: 'asset',
        fileName: NOTICES_FILE,
        source: noticesText('the web client', packages),
      });
      listed = new Set([
        ...outputs
          .filter((output) =>
            output.type === 'chunk'
              ? rendered.has(output.preliminaryFileName)
              : output.originalFileNames.length > 0,
          )
          .map((output) => output.fileName),
        ...styles,
      ]);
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
