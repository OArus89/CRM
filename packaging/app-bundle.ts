// The app in the server bundle (architecture §13): the APK the Android release build made, as
// app/motoservice.apk, beside an app.json that the server reads (apps/server/src/app-release.ts).
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export type AppManifest = {
  readonly versionName: string;
  readonly versionCode: number;
  readonly sha256: string;
  readonly size: number;
};

/** The part of the Android Gradle plugin's output-metadata.json, written beside its APKs, that the bundle reads. */
type OutputMetadata = {
  readonly elements?: readonly {
    readonly versionCode?: unknown;
    readonly versionName?: unknown;
    readonly outputFile?: unknown;
  }[];
};

/**
 * Copies the APK in `apkDir` (`assembleRelease` leaves it in apps/android/app/build/outputs/apk/release)
 * into `appDir`, with app.json. The APK must be the build of `version`, so that a bundle never
 * carries another release's app, and the only one there: the app ships as one universal APK.
 */
export async function addApp(
  apkDir: string,
  appDir: string,
  version: string,
): Promise<AppManifest> {
  const metadataFile = path.join(apkDir, 'output-metadata.json');
  const metadata = JSON.parse(await readFile(metadataFile, 'utf8')) as OutputMetadata;
  const elements = metadata.elements ?? [];
  const [element] = elements;
  if (element === undefined || elements.length !== 1) {
    throw new Error(`${metadataFile} lists ${elements.length} APKs, not one`);
  }
  const { versionCode, versionName, outputFile } = element;
  if (versionName !== version) {
    throw new Error(`${apkDir} holds the app ${String(versionName)}, not ${version}`);
  }
  if (typeof versionCode !== 'number' || !Number.isSafeInteger(versionCode) || versionCode <= 0) {
    throw new Error(`${metadataFile} has no valid versionCode`);
  }
  if (typeof outputFile !== 'string' || outputFile !== path.basename(outputFile)) {
    throw new Error(`${metadataFile} names no APK file in its own directory`);
  }
  const apk = await readFile(path.join(apkDir, outputFile));
  const manifest: AppManifest = {
    versionName,
    versionCode,
    sha256: createHash('sha256').update(apk).digest('hex'),
    size: apk.length,
  };
  await mkdir(appDir, { recursive: true });
  await writeFile(path.join(appDir, 'motoservice.apk'), apk);
  await writeFile(path.join(appDir, 'app.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}
