import swagger from '@fastify/swagger';
import { API_VERSION } from '@motoservice/contracts';
import type { FastifyInstance } from 'fastify';
import {
  createJsonSchemaTransform,
  createJsonSchemaTransformObject,
} from 'fastify-type-provider-zod';

/** What this file reads and changes as zod turns a schema into JSON Schema. */
type OverrideContext = {
  zodSchema: { _zod: { def: { type: string } } };
  jsonSchema: { additionalProperties?: unknown; type?: unknown };
};

const zodToJsonConfig = {
  override: ({ zodSchema, jsonSchema }: OverrideContext) => {
    // Responses never promise `additionalProperties: false`: `/api/v1` only grows, so a newer
    // server may send fields an older client doesn't know, and clients must ignore them.
    if (jsonSchema.additionalProperties === false) delete jsonSchema.additionalProperties;
    // A response without a body, such as a 204, is z.undefined(): @fastify/swagger leaves out the
    // content of a response only when its type is 'null'.
    if (zodSchema._zod.def.type === 'undefined') jsonSchema.type = 'null';
  },
};

const transformComponents = createJsonSchemaTransformObject({ zodToJsonConfig });

/** Collects the routes registered after it into an OpenAPI 3.0 document. */
export async function registerOpenApi(app: FastifyInstance): Promise<void> {
  await app.register(swagger, {
    openapi: {
      // 3.0 rather than 3.1: the Kotlin client generator supports it fully.
      openapi: '3.0.3',
      info: {
        title: 'MotoService API',
        description:
          "The REST API of a MotoService workshop server. Generated from the routes' zod schemas: never edit it by hand.",
        // The API version, not the server release, so the committed file changes only with the API.
        version: String(API_VERSION),
      },
    },
    transform: withFileBodies(createJsonSchemaTransform({ zodToJsonConfig })),
    // The type provider emits a request ("…Input") and a response variant of every named schema;
    // keep only the ones a route refers to.
    transformObject: (document) =>
      withoutUnusedSchemas(withPlainReferences(transformComponents(document))),
  });
}

type RouteTransform = ReturnType<typeof createJsonSchemaTransform>;

/**
 * A route that takes a file, such as a backup upload, reads the file itself, as it arrives: its
 * schema names the media types it consumes and has no body schema, which would make Fastify read
 * the whole body first and validate it. The document describes such a body as the file's bytes.
 */
function withFileBodies(transform: RouteTransform): RouteTransform {
  return (document) => {
    const transformed = transform(document);
    const { schema } = transformed;
    if (schema.consumes === undefined || schema.body !== undefined) return transformed;
    return { ...transformed, schema: { ...schema, body: { type: 'string', format: 'binary' } } };
  };
}

/** The OpenAPI document exactly as committed in `packages/contracts/openapi.json`. */
export function openApiJson(app: FastifyInstance): string {
  return `${JSON.stringify(app.swagger(), null, 2)}\n`;
}

type Document = ReturnType<ReturnType<typeof createJsonSchemaTransformObject>>;

const SCHEMA_REF = '#/components/schemas/';

/** The parts of an OpenAPI 3 document this file touches. */
type OpenApi3 = { paths?: unknown; components?: { schemas?: Record<string, unknown> } };

/**
 * zod makes an optional reference to a named schema `{ allOf: [{ $ref }] }`, so that the
 * reference could carry a description or `nullable` beside it, which OpenAPI 3.0 ignores beside a
 * `$ref`. Without any, the wrapper says no more than the reference does, so it becomes the plain
 * reference again: oasdiff compares schemas as they are written, and would read the wrapping of a
 * reference that became optional as a change to what the request must hold.
 */
export function withPlainReferences<T>(node: T): T {
  if (Array.isArray(node)) return node.map(withPlainReferences) as T;
  if (typeof node !== 'object' || node === null) return node;
  const object = Object.fromEntries(
    Object.entries(node).map(([key, value]) => [key, withPlainReferences(value)]),
  ) as Record<string, unknown>;
  const { allOf, ...rest } = object;
  if (!Array.isArray(allOf) || allOf.length !== 1 || Object.keys(rest).length > 0) {
    return object as T;
  }
  const [only] = allOf as unknown[];
  const isReference =
    typeof only === 'object' && only !== null && Object.keys(only).join() === '$ref';
  return (isReference ? only : object) as T;
}

function withoutUnusedSchemas(document: Document): Document {
  const openApi = document as OpenApi3;
  const schemas = openApi.components?.schemas ?? {};
  const used = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
    } else if (typeof node === 'object' && node !== null) {
      for (const [key, value] of Object.entries(node)) {
        if (key === '$ref' && typeof value === 'string' && value.startsWith(SCHEMA_REF)) {
          const name = value.slice(SCHEMA_REF.length);
          if (!used.has(name)) {
            used.add(name);
            visit(schemas[name]);
          }
        } else {
          visit(value);
        }
      }
    }
  };
  visit(openApi.paths);
  const kept = Object.fromEntries(Object.entries(schemas).filter(([name]) => used.has(name)));
  return { ...openApi, components: { ...openApi.components, schemas: kept } } as Document;
}
