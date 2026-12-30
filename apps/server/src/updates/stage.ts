import { access, lstat, mkdtemp, readdir, readFile, rename, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import * as tar from 'tar';
import { z } from 'zod';
import { syncToDisk } from '../host/index.ts';
import { VERSION_PATTERN } from './semver.ts';

/** The updater's work in progress in versions/, removed when an interrupted update left it. */
const WORK_PREFIXES = ['.download-', '.staging-', '.retired-'];

const bundleSchema = z.object({ version: z.string(), platform: z.string() });

/**
 * Unpacks the bundle of a release tarball, which the manifest's SHA-256 has vouched for, into
 * versions/<VERSION>, where the launcher starts it (architecture §6). A folder already there, say
 * from an update that never got to start, makes way for it. The bundle is on the disk when this
 * returns, so that a power loss cannot leave pending.json asking for a version with empty files.
 */
export async function stageRelease(
  versionsDir: string,
  tarball: string,
  version: string,
  platform: string,
): Promise<void> {
  const staging = await mkdtemp(path.join(versionsDir, `.staging-${version}-`));
  try {
    const bundle = `motoservice-${version}-${platform}/bundle/`;
    await tar.x({
      file: tarball,
      cwd: staging,
      strip: 2,
      filter: (entry) => entry.startsWith(bundle) && entry.length > bundle.length,
    });
    let described: z.output<typeof bundleSchema>;
    try {
      const text = await readFile(path.join(staging, 'bundle.json'), 'utf8');
      described = bundleSchema.parse(JSON.parse(text));
    } catch {
      throw new Error(`the tarball has no ${bundle}bundle.json`);
    }
    if (described.version !== version || described.platform !== platform) {
      throw new Error(`its bundle is ${described.version} for ${described.platform}`);
    }
    for (const file of ['node/bin/node', 'server/main.mjs']) {
      try {
        await access(path.join(staging, file));
      } catch {
        throw new Error(`its bundle has no ${file}`);
      }
    }

    const written = await readdir(staging, { recursive: true, withFileTypes: true });
    for (const entry of written) {
      if (entry.isFile() || entry.isDirectory()) {
        await syncToDisk(path.join(entry.parentPath, entry.name));
      }
    }
    await syncToDisk(staging);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }

  const target = path.join(versionsDir, version);
  let retired: string | undefined;
  let moved = false;
  try {
    retired = await mkdtemp(path.join(versionsDir, `.retired-${version}-`));
    try {
      await rename(target, path.join(retired, version));
      moved = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await rename(staging, target);
  } catch (error) {
    if (retired !== undefined) {
      // The copy that was there goes back, which pending.json may still name. Should that fail
      // too, the copy stays in the folder it was moved to, until tidyVersions.
      if (moved) await rename(path.join(retired, version), target).catch(() => undefined);
      await rmdir(retired).catch(() => undefined);
    }
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  // The new copy is in place, once that is on the disk. The old one may fail to go without harm:
  // tidyVersions removes what is left of it.
  await syncToDisk(versionsDir);
  await rm(retired, { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Removes what an interrupted update left in versions/, and the version folders REMOVABLE picks,
 * given each one's version and when the folder last changed (ms since the epoch). Returns the
 * versions it removed.
 */
export async function tidyVersions(
  versionsDir: string,
  removable: (version: string, changedAt: number) => boolean,
): Promise<string[]> {
  const removed: string[] = [];
  for (const entry of await readdir(versionsDir, { withFileTypes: true })) {
    const target = path.join(versionsDir, entry.name);
    if (WORK_PREFIXES.some((prefix) => entry.name.startsWith(prefix))) {
      await rm(target, { recursive: true, force: true });
    } else if (entry.isDirectory() && VERSION_PATTERN.test(entry.name)) {
      // A rename changes the ctime too, so a folder just moved into place counts as changed.
      const { mtimeMs, ctimeMs } = await lstat(target);
      if (!removable(entry.name, Math.max(mtimeMs, ctimeMs))) continue;
      await rm(target, { recursive: true, force: true });
      removed.push(entry.name);
    }
  }
  return removed;
}
