import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

/** The APK's name in a bundle's app/ directory. */
export const APK_FILE = 'motoservice.apk';
/** What `pnpm bundle` wrote about it (packaging/app-bundle.ts). */
export const APP_MANIFEST_FILE = 'app.json';

/** The version name goes into a download's file name, so it holds only a SemVer version's characters. */
const appManifest = z.object({
  versionName: z.string().regex(/^[0-9A-Za-z.+-]{1,64}$/),
  versionCode: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive(),
});

export type AppRelease = z.infer<typeof appManifest> & {
  /** The APK's absolute path. */
  readonly file: string;
};

/**
 * The APK this release carries (architecture §13), or null when its bundle carries none. An
 * app.json that doesn't parse, or an APK of another size or SHA-256, means a broken bundle: the
 * server then refuses to start, and the launcher rolls the update back. So the SHA-256 that meta
 * and the bootstrap page show is always the served file's.
 */
export async function readAppRelease(appDir: string): Promise<AppRelease | null> {
  let text: string;
  try {
    text = await readFile(path.join(appDir, APP_MANIFEST_FILE), 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
  const manifest = appManifest.parse(JSON.parse(text));
  const file = path.join(appDir, APK_FILE);
  const { size } = await stat(file);
  if (size !== manifest.size) {
    throw new Error(`${file} holds ${size} bytes, but ${APP_MANIFEST_FILE} says ${manifest.size}`);
  }
  if ((await sha256Of(file)) !== manifest.sha256) {
    throw new Error(`${file} doesn't match the SHA-256 in ${APP_MANIFEST_FILE}`);
  }
  return { ...manifest, file };
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
