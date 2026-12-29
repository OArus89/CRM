import { errorResponse } from '@motoservice/contracts';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { SERVER_VERSION_HEADER } from '../app.ts';
import { buildTestApi, TEST_SERVER_VERSION } from '../test-app.ts';
import { enforceRouteAccess, isRouteAccess } from './access.ts';

const { app, routes } = await buildTestApi();
afterAll(() => app.close());

describe('route walk', () => {
  it('finds the API routes', () => {
    expect(routes).toContainEqual({ method: 'GET', url: '/api/v1/meta', access: { public: true } });
  });

  it('every route declares public or requires', () => {
    expect(routes.filter((route) => !isRouteAccess(route.access))).toEqual([]);
  });

  // Typed as plain objects, as a JavaScript caller could pass them: the types reject all of these.
  it.each<[string, object]>([
    ['no config', {}],
    ['no access', { config: {} }],
    ['public: false', { config: { access: { public: false } } }],
    ['an empty requires', { config: { access: { requires: [] } } }],
    ['a malformed permission code', { config: { access: { requires: ['Work orders'] } } }],
    ['both forms at once', { config: { access: { public: true, requires: ['clients.read'] } } }],
  ])('a route with %s stops the server from starting', async (_case, options) => {
    const bare = Fastify();
    enforceRouteAccess(bare);
    await expect(async () => {
      bare.route({
        ...options,
        method: 'GET',
        url: '/undeclared',
        handler: () => 'reachable',
      });
      await bare.ready();
    }).rejects.toThrow('GET /undeclared declares neither');
    await bare.close();
  });
});

describe('access at request time', () => {
  it('turns away a protected route until authentication exists', async () => {
    const guarded = Fastify();
    enforceRouteAccess(guarded);
    guarded.get('/guarded', { config: { access: { requires: ['clients.read'] } } }, () => 'secret');
    await guarded.ready();

    const response = await guarded.inject({ method: 'GET', url: '/guarded' });

    expect(response.statusCode).toBe(401);
    expect(response.body).not.toContain('secret');
    await guarded.close();
  });

  it('answers an unknown route with a NOT_FOUND error and the version header', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/nothing-here' });

    expect(response.statusCode).toBe(404);
    expect(errorResponse.parse(response.json()).error.code).toBe('NOT_FOUND');
    expect(response.headers[SERVER_VERSION_HEADER]).toBe(TEST_SERVER_VERSION);
  });
});
