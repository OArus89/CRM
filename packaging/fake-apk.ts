// For tests: what the Android release build leaves, without running it.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** A directory like the one `assembleRelease` leaves: an APK and its output-metadata.json. */
export async function fakeApkDir(
  dir: string,
  versionName: string,
  versionCode: number,
  apk: Buffer,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'app-release.apk'), apk);
  await writeFile(
    path.join(dir, 'output-metadata.json'),
    JSON.stringify({
      version: 3,
      artifactType: { type: 'APK', kind: 'Directory' },
      applicationId: 'ru.motoservice.crm',
      variantName: 'release',
      elements: [
        {
          type: 'SINGLE',
          filters: [],
          attributes: [],
          versionCode,
          versionName,
          outputFile: 'app-release.apk',
        },
      ],
      elementType: 'File',
    }),
  );
}
