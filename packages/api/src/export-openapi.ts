// `pnpm api:generate`: writes packages/contracts/openapi.json and the Android app's Kotlin client
// (kotlin-client.ts). CI fails when the committed files differ from what the routes produce.
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KOTLIN_PACKAGE, kotlinClient, type OpenApiDocument } from './kotlin-client.ts';
import { generateOpenApiJson } from './openapi-document.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));

const openApiTarget = path.join(root, 'packages/contracts/openapi.json');
const json = await generateOpenApiJson();
await writeFile(openApiTarget, json);
console.log(`Wrote ${openApiTarget}`);

// The package's directory holds only generated files, so a file nothing generates any more goes.
const kotlinTarget = path.join(
  root,
  'apps/android/app/src/main/kotlin',
  ...KOTLIN_PACKAGE.split('.'),
);
await mkdir(kotlinTarget, { recursive: true });
const files = kotlinClient(JSON.parse(json) as OpenApiDocument);
for (const name of await readdir(kotlinTarget)) {
  if (!files.has(name)) await rm(path.join(kotlinTarget, name));
}
for (const [name, text] of files) await writeFile(path.join(kotlinTarget, name), text);
console.log(`Wrote ${kotlinTarget}`);
