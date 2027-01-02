import { errorResponse } from '@motoservice/contracts';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { SERVER_VERSION_HEADER } from '../app.ts';
import {
  addDevice,
  buildTestApi,
  credentialHeaders,
  signedInAs,
  TEST_SERVER_VERSION,
} from '../testing.ts';
import { enforceRouteAccess, isRouteAccess } from './access.ts';

const api = await buildTestApi();
const { app, routes } = api;
afterAll(() => app.close());

describe('route walk', () => {
  it('finds the API routes', () => {
    expect(routes).toContainEqual({ method: 'GET', url: '/api/v1/meta', access: { public: true } });
    expect(routes).toContainEqual({
      method: 'POST',
      url: '/api/v1/auth/sign-out',
      access: { signedIn: true },
    });
  });

  it('every route declares public, signedIn or requires', () => {
    expect(routes.filter((route) => !isRouteAccess(route.access))).toEqual([]);
  });

  // Typed as plain objects, as a JavaScript caller could pass them: the types reject all of these.
  it.each<[string, object]>([
    ['no config', {}],
    ['no access', { config: {} }],
    ['public: false', { config: { access: { public: false } } }],
    ['signedIn: false', { config: { access: { signedIn: false } } }],
    ['an empty requires', { config: { access: { requires: [] } } }],
    ['a malformed permission code', { config: { access: { requires: ['Work orders'] } } }],
    [
      'a code missing from the catalog',
      { config: { access: { requires: ['work_orders.teleport'] } } },
    ],
    ['both forms at once', { config: { access: { public: true, requires: ['scan.resolve'] } } }],
  ])('a route with %s stops the server from starting', async (_case, options) => {
    const bare = Fastify();
    enforceRouteAccess(bare, () => ({ kind: 'unpaired' }));
    await expect(async () => {
      bare.route({
        ...options,
        method: 'GET',
        url: '/undeclared',
        handler: () => 'reachable',
      });
      await bare.ready();
    }).rejects.toThrow('GET /undeclared declares none of');
    await bare.close();
  });

  it('a server that authenticates no one serves only public routes', async () => {
    const bootstrap = Fastify();
    enforceRouteAccess(bootstrap);
    bootstrap.get('/', { config: { access: { public: true } } }, () => 'page');
    await expect(async () => {
      bootstrap.get('/secret', { config: { access: { signedIn: true } } }, () => 'secret');
      await bootstrap.ready();
    }).rejects.toThrow('GET /secret is not public');
    await bootstrap.close();
  });
});

describe('access at request time', () => {
  const resolve = (headers: Record<string, string>) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/scan/resolve',
      headers,
      payload: { code: 'MS1:work_order:7' },
    });

  it('turns away a device that is not paired', async () => {
    const response = await resolve({});

    expect(response.statusCode).toBe(401);
    expect(errorResponse.parse(response.json()).error.code).toBe('DEVICE_NOT_PAIRED');
  });

  it('turns away a paired device with no one signed in on it', async () => {
    const response = await resolve(credentialHeaders(addDevice(api.db, api.workshopId)));

    expect(response.statusCode).toBe(401);
    expect(errorResponse.parse(response.json()).error.code).toBe('UNAUTHENTICATED');
  });

  it('turns away a user who lacks the permission, naming it', async () => {
    const headers = await signedInAs(api, { login: 'no-rights', permissions: [] });

    const response = await resolve(headers);

    expect(response.statusCode).toBe(403);
    expect(errorResponse.parse(response.json()).error).toEqual({
      code: 'FORBIDDEN',
      message: 'Missing permission: scan.resolve',
    });
  });

  it('lets through a user who holds the permission', async () => {
    const headers = await signedInAs(api, { login: 'scanner', permissions: ['scan.resolve'] });

    const response = await resolve(headers);

    expect(response.statusCode).toBe(200);
  });

  it('answers an unknown route with a NOT_FOUND error and the version header', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/nothing-here' });

    expect(response.statusCode).toBe(404);
    expect(errorResponse.parse(response.json()).error.code).toBe('NOT_FOUND');
    expect(response.headers[SERVER_VERSION_HEADER]).toBe(TEST_SERVER_VERSION);
  });

  it('sends the version header with a refusal too', async () => {
    const response = await resolve({});

    expect(response.headers[SERVER_VERSION_HEADER]).toBe(TEST_SERVER_VERSION);
  });
});
