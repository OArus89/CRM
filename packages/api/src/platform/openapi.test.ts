import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { generateOpenApiJson } from '../openapi-document.ts';

describe('OpenAPI document', () => {
  it('describes the meta route with a named schema', async () => {
    const document = JSON.parse(await generateOpenApiJson()) as {
      openapi: string;
      paths: Record<string, { get?: { operationId?: string } }>;
      components?: { schemas?: Record<string, unknown> };
    };

    expect(document.openapi).toBe('3.0.3');
    expect(document.paths['/api/v1/meta']?.get?.operationId).toBe('getMeta');
    expect(document.components?.schemas).toHaveProperty('Meta');
  });

  it('is the same on every run, so the committed copy can be checked', async () => {
    expect(await generateOpenApiJson()).toBe(await generateOpenApiJson());
  });

  it('matches the committed packages/contracts/openapi.json (run pnpm api:generate)', async () => {
    const committed = await readFile(
      new URL('../../../contracts/openapi.json', import.meta.url),
      'utf8',
    );
    expect(await generateOpenApiJson()).toBe(committed);
  });
});
