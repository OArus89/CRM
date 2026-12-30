// For tests: what the Android release build leaves, without running it.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The smallest file that passes for a signed APK: an APK Signing Block's magic, then an empty ZIP
 * central directory's end record pointing just past it. `payload` makes one fake differ from another.
 */
export function fakeSignedApk(payload: string): Buffer {
  const content = Buffer.from(payload, 'utf8');
  const magic = Buffer.from('APK Sig Block 42', 'latin1');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(content.length + magic.length, 16);
  return Buffer.concat([content, magic, end]);
}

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
