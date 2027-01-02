// `pnpm package:linux`: the release tarball dist/motoservice-<version>-<platform>.tar.gz, from the
// bundle and launcher that `pnpm bundle` built, with install.sh and the systemd unit. Modes and
// owners are set here rather than taken from the disk, so a tarball built on Windows works too.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as tar from 'tar';

const ROOT = path.resolve(import.meta.dirname, '..');

export type LinuxPackageInput = {
  /** The version bundle: dist/bundle. */
  readonly bundleDir: string;
  /** The launcher: dist/launcher. */
  readonly launcherDir: string;
  readonly outDir: string;
  /** The modification time of every entry, so the same input gives the same tarball. */
  readonly mtime: Date;
};

/** Paths inside the package that must be executable; everything else is 0644 or a 0755 folder. */
const EXECUTABLES = new Set(['install.sh', 'bundle/node/bin/node']);

/** Writes the tarball and its .sha256 next to it, and returns the tarball's path. */
export async function writeLinuxPackage(input: LinuxPackageInput): Promise<string> {
  const bundle = JSON.parse(await readFile(path.join(input.bundleDir, 'bundle.json'), 'utf8')) as {
    version: string;
    platform: string;
  };
  const name = `motoservice-${bundle.version}-${bundle.platform}`;
  const stage = path.join(input.outDir, `${name}.staging`);
  const top = path.join(stage, name);

  await rm(stage, { recursive: true, force: true });
  await mkdir(top, { recursive: true });
  for (const file of ['install.sh', 'motoservice.service']) {
    await cp(path.join(ROOT, 'packaging/linux', file), path.join(top, file));
  }
  await cp(input.launcherDir, path.join(top, 'launcher'), { recursive: true });
  await cp(input.bundleDir, path.join(top, 'bundle'), { recursive: true });

  const tarball = path.join(input.outDir, `${name}.tar.gz`);
  try {
    await tar.c(
      {
        file: tarball,
        cwd: stage,
        gzip: true,
        portable: true,
        noDirRecurse: true,
        mtime: input.mtime,
        onWriteEntry: (entry) => {
          const inside = entry.path.slice(name.length + 1).replace(/\/$/, '');
          entry.mode = entry.type === 'Directory' || EXECUTABLES.has(inside) ? 0o755 : 0o644;
          entry.uid = 0;
          entry.gid = 0;
          entry.mtime = input.mtime; // portable leaves folders without one
        },
      },
      [name, ...(await listTree(top)).map((entry) => `${name}/${entry}`)],
    );
  } finally {
    await rm(stage, { recursive: true, force: true });
  }

  const digest = createHash('sha256')
    .update(await readFile(tarball))
    .digest('hex');
  await writeFile(`${tarball}.sha256`, `${digest}  ${path.basename(tarball)}\n`);
  return tarball;
}

/** Every folder and file under `dir`, as sorted relative paths with `/`: a folder before its contents. */
async function listTree(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true });
  return entries.map((entry) => entry.split(path.sep).join('/')).sort();
}

/** SOURCE_DATE_EPOCH, or the time of the commit built. */
function sourceDate(): Date {
  const epoch =
    process.env.SOURCE_DATE_EPOCH ??
    execFileSync('git', ['log', '-1', '--format=%ct'], { cwd: ROOT, encoding: 'utf8' }).trim();
  return new Date(Number(epoch) * 1000);
}

if (import.meta.main) {
  const tarball = await writeLinuxPackage({
    bundleDir: path.join(ROOT, 'dist/bundle'),
    launcherDir: path.join(ROOT, 'dist/launcher'),
    outDir: path.join(ROOT, 'dist'),
    mtime: sourceDate(),
  });
  console.log(`Package ${path.relative(ROOT, tarball)}`);
}
