// `pnpm bundle`: the self-contained server bundle (architecture §6) in dist/bundle/, and the
// launcher in dist/launcher/. MOTOSERVICE_VERSION names the release (0.0.0-dev by default), and
// MOTOSERVICE_PLATFORM the machines it runs on: linux-x64 (the default) or linux-arm64 (ADR 0003).
// Any machine builds either. The bundle directory becomes /opt/motoservice/versions/<version>/ on
// the server.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as tar from 'tar';
import { addApp } from './app-bundle.ts';
import { bundleLauncher, bundleServer } from './esbuild.ts';
import runtime from './node-runtime.json' with { type: 'json' };

const ROOT = path.resolve(import.meta.dirname, '..');
/** The platforms a bundle can be for: those node-runtime.json pins a Node runtime for. */
type Platform = keyof typeof runtime.sha256;
const PLATFORM = platformToBuild(process.env.MOTOSERVICE_PLATFORM || 'linux-x64');
/** What the canary and stable pipelines produce (release-process §4), or a local build. */
const VERSION = /^(?:\d+\.\d+\.\d+(?:-canary\.\d+)?|0\.0\.0-dev)$/;

const version = process.env.MOTOSERVICE_VERSION || '0.0.0-dev';
if (!VERSION.test(version)) {
  throw new Error(`MOTOSERVICE_VERSION must look like 1.4.0 or 1.4.0-canary.7, not ${version}`);
}
const webDir = path.join(ROOT, 'apps/web/dist');
if (!existsSync(path.join(webDir, 'index.html'))) {
  throw new Error('The web client is not built: run pnpm build first');
}

const bundleDir = path.join(ROOT, 'dist/bundle');
const launcherDir = path.join(ROOT, 'dist/launcher');
await rm(bundleDir, { recursive: true, force: true });
await rm(launcherDir, { recursive: true, force: true });

await bundleServer(bundleDir, version, PLATFORM);
await bundleLauncher(path.join(launcherDir, 'launcher.mjs'));
await cp(webDir, path.join(bundleDir, 'web'), { recursive: true });
// The app of the same release (architecture §13), from the output directory of the Android release
// build, once the canary pipeline has signed it (release-process §5). In a bundle without it the
// server offers no app, and meta says so.
const apkDir = process.env.MOTOSERVICE_APK_DIR;
if (apkDir) {
  const app = await addApp(path.resolve(apkDir), path.join(bundleDir, 'app'), version);
  console.log(`App ${app.versionName} (versionCode ${app.versionCode}) in the bundle`);
}
await extractNodeRuntime(path.join(bundleDir, 'node'));
await writeFile(
  path.join(bundleDir, 'bundle.json'),
  `${JSON.stringify({ version, platform: PLATFORM, node: runtime.version, commit: commit() }, null, 2)}\n`,
);
console.log(`Bundle ${version} (${PLATFORM}) in ${path.relative(ROOT, bundleDir)}`);

function platformToBuild(platform: string): Platform {
  if (!Object.hasOwn(runtime.sha256, platform)) {
    const known = Object.keys(runtime.sha256).join(' or ');
    throw new Error(`MOTOSERVICE_PLATFORM must be ${known}, not ${platform}`);
  }
  return platform as Platform;
}

/** Node's official build for PLATFORM, downloaded once and checked against the pinned SHA-256. */
async function extractNodeRuntime(target: string): Promise<void> {
  const name = `node-v${runtime.version}-${PLATFORM}`;
  const expected = runtime.sha256[PLATFORM];
  const cacheDir = path.join(ROOT, 'node_modules/.cache/motoservice-runtime');
  const archive = path.join(cacheDir, `${name}.tar.gz`);

  if (!existsSync(archive) || sha256(await readFile(archive)) !== expected) {
    const url = `${runtime.source}v${runtime.version}/${name}.tar.gz`;
    console.log(`Downloading ${url}`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const actual = sha256(bytes);
    if (actual !== expected) {
      throw new Error(`${url} has SHA-256 ${actual}, but node-runtime.json pins ${expected}`);
    }
    await mkdir(cacheDir, { recursive: true });
    await writeFile(`${archive}.tmp`, bytes);
    await rename(`${archive}.tmp`, archive);
  }

  await mkdir(target, { recursive: true });
  const wanted = new Set([`${name}/bin/node`, `${name}/LICENSE`]);
  await tar.x({ file: archive, cwd: target, strip: 1, filter: (entry) => wanted.has(entry) });
  for (const entry of ['bin/node', 'LICENSE']) {
    if (!existsSync(path.join(target, entry))) throw new Error(`${archive} has no ${entry}`);
  }
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The commit built, marked -dirty when the working tree has changes. */
function commit(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' });
    return dirty.trim() === '' ? head : `${head}-dirty`;
  } catch {
    return 'unknown';
  }
}
