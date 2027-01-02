import { describe, expect, it } from 'vitest';
import { kotlinClient, type OpenApiDocument } from './kotlin-client.ts';

function models(schemas: NonNullable<OpenApiDocument['components']>['schemas']): string {
  return kotlinClient({ components: { schemas } }).get('ApiModels.kt') ?? '';
}

function api(paths: OpenApiDocument['paths'], schemas = {}): string {
  return kotlinClient({ paths, components: { schemas } }).get('MotoServiceApi.kt') ?? '';
}

const OK = {
  '200': { content: { 'application/json': { schema: { $ref: '#/components/schemas/Thing' } } } },
};
const THING = {
  Thing: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
};

describe('kotlinClient models', () => {
  it('maps required, optional and nullable properties', () => {
    const text = models({
      Vehicle: {
        type: 'object',
        description: 'A vehicle',
        properties: {
          vin: { type: 'string', description: 'The VIN' },
          mileage: { type: 'integer', maximum: 9007199254740991 },
          price: { type: 'number' },
          archived: { type: 'boolean' },
          note: { type: 'string', nullable: true },
          color: { type: 'string' },
        },
        required: ['vin', 'mileage', 'price', 'archived', 'note'],
      },
    });

    expect(text).toContain(
      [
        '/**',
        ' * A vehicle',
        ' */',
        '@Serializable',
        'data class Vehicle(',
        '    /**',
        '     * The VIN',
        '     */',
        '    val vin: String,',
        '    val mileage: Long,',
        '    val price: Double,',
        '    val archived: Boolean,',
        '    val note: String?,',
        '    val color: String? = null,',
        ')',
      ].join('\n'),
    );
  });

  it('keeps enums as strings, and an integer literal as a Long', () => {
    const text = models({
      Status: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['a', 'b'] },
          api: { type: 'number', enum: [1] },
        },
        required: ['kind', 'api'],
      },
    });

    expect(text).toContain('    val kind: String,\n    val api: Long,');
  });

  it('refers to other schemas, also through a nullable allOf, in lists and maps', () => {
    const text = models({
      Order: {
        type: 'object',
        properties: {
          lines: { type: 'array', items: { $ref: '#/components/schemas/Line' } },
          owner: { nullable: true, allOf: [{ $ref: '#/components/schemas/Line' }] },
          totals: { type: 'object', additionalProperties: { type: 'integer' } },
        },
        required: ['lines', 'owner', 'totals'],
      },
      Line: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    });

    expect(text).toContain(
      '    val lines: List<Line>,\n    val owner: Line?,\n    val totals: Map<String, Long>,',
    );
  });

  it('nests a class for each inline object', () => {
    const text = models({
      Error: {
        type: 'object',
        properties: {
          error: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
          details: {
            type: 'array',
            items: { type: 'object', properties: { at: { type: 'string' } }, required: ['at'] },
          },
          list: { type: 'object', properties: { size: { type: 'integer' } }, required: ['size'] },
        },
        required: ['error', 'details', 'list'],
      },
    });

    expect(text).toContain(
      'data class ApiError(\n    val error: Error,\n    val details: List<DetailsItem>,',
    );
    expect(text).toContain(
      '    val list: ListObject,\n) {\n    @Serializable\n    data class Error(',
    );
    expect(text).toContain('    data class DetailsItem(\n        val at: String,\n    )');
    expect(text).toContain('    data class ListObject(\n        val size: Long,\n    )');
  });

  it('keeps a comment marker in a description from opening or closing the comment', () => {
    const text = models({
      Path: {
        type: 'object',
        description: 'Paths like /api/v1/* and */ marks',
        properties: { value: { type: 'string' } },
        required: ['value'],
      },
    });

    expect(text).toContain(' * Paths like /api/v1/&#42; and *&#47; marks');
  });

  it('prefixes a schema named like a type Kotlin or the client already has', () => {
    const text = models({
      Double: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'] },
    });

    expect(text).toContain('data class ApiDouble(\n    val value: Double,');
  });

  it('refuses two schemas that would be the same class', () => {
    const thing = { type: 'object', properties: { code: { type: 'string' } } };

    expect(() => models({ Error: thing, ApiError: thing })).toThrow('ApiError, which is taken');
  });

  it('refuses an inline object whose class would hide a schema its siblings use', () => {
    expect(() =>
      models({
        ScanMatch: { type: 'object', properties: { id: { type: 'string' } } },
        Order: {
          type: 'object',
          properties: {
            scanMatch: { type: 'object', properties: { id: { type: 'string' } } },
            matches: { type: 'array', items: { $ref: '#/components/schemas/ScanMatch' } },
          },
        },
      }),
    ).toThrow('ScanMatch, which is taken');
  });

  it('refuses two inline objects that would be the same class', () => {
    const inline = { type: 'object', properties: { id: { type: 'string' } } };

    expect(() =>
      models({
        Order: {
          type: 'object',
          properties: { line: { type: 'array', items: inline }, lineItem: inline },
        },
      }),
    ).toThrow('LineItem, which is taken');
  });

  it('puts a keyword property name in backticks', () => {
    const text = models({
      Link: { type: 'object', properties: { object: { type: 'string' } }, required: ['object'] },
    });

    expect(text).toContain('    val `object`: String,');
  });

  it.each([
    ['anyOf', { anyOf: [{ type: 'string' }, { type: 'integer' }] }, 'anyOf and oneOf'],
    ['an untyped value', {}, 'without a supported type'],
    ['an object without properties', { type: 'object' }, 'needs properties'],
    [
      'an allOf of two schemas',
      { allOf: [{ $ref: '#/components/schemas/A' }, { type: 'string' }] },
      'allOf',
    ],
  ])('refuses %s rather than guess', (_case, schema, message) => {
    expect(() =>
      models({ Thing: { type: 'object', properties: { value: schema }, required: ['value'] } }),
    ).toThrow(message);
  });

  it('refuses a property name that is no Kotlin identifier', () => {
    expect(() =>
      models({ Thing: { type: 'object', properties: { 'two words': { type: 'string' } } } }),
    ).toThrow('no Kotlin identifier');
  });
});

describe('kotlinClient api', () => {
  it('sends a JSON body and decodes the response', () => {
    const text = api(
      {
        '/api/v1/things': {
          post: {
            operationId: 'createThing',
            summary: 'Creates a thing',
            requestBody: {
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Thing' } } },
            },
            responses: { '201': OK['200'], default: {} },
          },
        },
      },
      THING,
    );

    expect(text).toContain(
      [
        '    /**',
        '     * Creates a thing',
        '     *',
        '     * `POST /api/v1/things`',
        '     */',
        '    suspend fun createThing(body: Thing): Thing =',
        '        transport.call(',
        '            method = "POST",',
        '            path = listOf("api", "v1", "things"),',
        '            body = ApiBody(body, Thing.serializer()),',
        '            response = Thing.serializer(),',
        '        )',
      ].join('\n'),
    );
  });

  it('imports ApiBody only when an operation sends a body', () => {
    const withBody = api(
      {
        '/a': {
          post: {
            operationId: 'a',
            requestBody: {
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Thing' } } },
            },
            responses: OK,
          },
        },
      },
      THING,
    );
    const without = api({ '/a': { get: { operationId: 'a', responses: OK } } }, THING);

    expect(withBody).toContain(
      'import ru.motoservice.crm.api.ApiBody\nimport ru.motoservice.crm.api.ApiTransport\n',
    );
    expect(without).not.toContain('ApiBody');
  });

  it('fills path parameters and passes query parameters', () => {
    const text = api(
      {
        '/api/v1/things/{id}': {
          get: {
            operationId: 'getThing',
            parameters: [
              { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
              { name: 'expand', in: 'query', schema: { type: 'boolean' } },
              { name: 'q', in: 'query', required: true, schema: { type: 'string' } },
            ],
            responses: OK,
          },
        },
      },
      THING,
    );

    expect(text).toContain(
      '    suspend fun getThing(id: Long, expand: Boolean? = null, q: String): Thing =',
    );
    expect(text).toContain('            path = listOf("api", "v1", "things", id.toString()),');
    expect(text).toContain('            query = listOf("expand" to expand?.toString(), "q" to q),');
  });

  it('passes header parameters, such as an Idempotency-Key, as strings', () => {
    const text = api(
      {
        '/api/v1/things': {
          post: {
            operationId: 'createThing',
            parameters: [
              { name: 'idempotency-key', in: 'header', required: true, schema: { type: 'string' } },
              { name: 'x-trace', in: 'header', schema: { type: 'string' } },
            ],
            responses: { '201': OK['200'] },
          },
        },
      },
      THING,
    );

    expect(text).toContain(
      '    suspend fun createThing(idempotencyKey: String, xTrace: String? = null): Thing =',
    );
    expect(text).toContain(
      '            requestHeaders = listOf("idempotency-key" to idempotencyKey, "x-trace" to xTrace),',
    );
  });

  it('leaves out an operation that takes a file, which only the web client sends', () => {
    const text = api(
      {
        '/api/v1/uploads': {
          post: {
            operationId: 'uploadThing',
            parameters: [
              { name: 'x-key', in: 'header', required: true, schema: { type: 'string' } },
            ],
            requestBody: {
              required: true,
              content: { 'application/gzip': { schema: { type: 'string', format: 'binary' } } },
            },
            responses: { '201': OK['200'] },
          },
        },
        '/api/v1/things': { get: { operationId: 'listThings', responses: OK } },
      },
      THING,
    );

    expect(text).toContain('suspend fun listThings(');
    expect(text).not.toContain('uploadThing');
    expect(text).not.toContain('ApiBody');
  });

  it('sends without decoding when the response has no body', () => {
    const text = api({
      '/api/v1/things/{id}': {
        delete: {
          operationId: 'archiveThing',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '204': {} },
        },
      },
    });

    expect(text).toContain(
      '    suspend fun archiveThing(id: String): Unit =\n        transport.send(',
    );
    expect(text).not.toContain('response =');
  });

  it.each<[string, OpenApiDocument['paths'], string]>([
    ['no operationId', { '/a': { get: { responses: OK } } }, 'no operationId'],
    [
      'a cookie parameter',
      {
        '/a': {
          get: {
            operationId: 'a',
            parameters: [{ name: 'session', in: 'cookie', schema: { type: 'string' } }],
            responses: OK,
          },
        },
      },
      'cookie parameters',
    ],
    [
      'a header that is not a string',
      {
        '/a': {
          get: {
            operationId: 'a',
            parameters: [{ name: 'x-count', in: 'header', schema: { type: 'integer' } }],
            responses: OK,
          },
        },
      },
      'the header x-count must be a string',
    ],
    [
      'an inline response schema',
      {
        '/a': {
          get: {
            operationId: 'a',
            responses: {
              '200': {
                content: {
                  'application/json': {
                    schema: { type: 'object', properties: { a: { type: 'string' } } },
                  },
                },
              },
            },
          },
        },
      },
      'named object schema',
    ],
    [
      'a bare list as the response',
      {
        '/a': {
          get: {
            operationId: 'a',
            responses: {
              '200': {
                content: {
                  'application/json': {
                    schema: { type: 'array', items: { $ref: '#/components/schemas/Thing' } },
                  },
                },
              },
            },
          },
        },
      },
      'named object schema',
    ],
    [
      'a bare value as the request body',
      {
        '/a': {
          post: {
            operationId: 'a',
            requestBody: { content: { 'application/json': { schema: { type: 'string' } } } },
            responses: OK,
          },
        },
      },
      'named object schema',
    ],
    [
      'no 2xx response',
      { '/a': { get: { operationId: 'a', responses: { default: {} } } } },
      'no 2xx',
    ],
  ])('refuses %s', (_case, paths, message) => {
    expect(() => api(paths, THING)).toThrow(message);
  });
});
