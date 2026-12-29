// `pnpm api:generate`: writes packages/contracts/openapi.json. CI fails when the committed file
// differs from what the routes produce.
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { generateOpenApiJson } from './openapi-document.ts';

const target = fileURLToPath(new URL('../../contracts/openapi.json', import.meta.url));
await writeFile(target, await generateOpenApiJson());
console.log(`Wrote ${target}`);
