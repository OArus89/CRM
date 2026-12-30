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
 * app.json that doesn't parse, or an APK of another size, means a broken bundle: the server then
 * refuses to start, and the launcher rolls the update back.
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
  return { ...manifest, file };
}
