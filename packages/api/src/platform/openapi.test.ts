import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { generateOpenApiJson } from '../openapi-document.ts';
import { withPlainReferences } from './openapi.ts';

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

  it('writes an optional reference as the plain reference, as a required one is written', () => {
    const reference = { $ref: '#/components/schemas/Device' };
    const schema = {
      type: 'object',
      properties: {
        optional: { allOf: [reference] },
        described: { description: 'Kept', allOf: [reference] },
        nullable: { nullable: true, allOf: [reference] },
        composed: { allOf: [reference, { type: 'object' }] },
      },
    };

    expect(withPlainReferences(schema).properties).toEqual({
      optional: reference,
      // Beside a $ref, OpenAPI 3.0 would ignore these: the wrapper stays.
      described: { description: 'Kept', allOf: [reference] },
      nullable: { nullable: true, allOf: [reference] },
      composed: { allOf: [reference, { type: 'object' }] },
    });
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
