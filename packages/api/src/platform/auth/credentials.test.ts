import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { credentialsOf, parseCookies, type Credentials } from './credentials.ts';

async function credentialsFor(headers: Record<string, string>): Promise<Credentials> {
  const app = Fastify();
  app.get('/', (request) => credentialsOf(request));
  const response = await app.inject({ method: 'GET', url: '/', headers });
  await app.close();
  return response.json();
}

describe('credentialsOf', () => {
  it('reads a browser credentials from its cookies', async () => {
    expect(
      await credentialsFor({ cookie: 'theme=dark; motoservice_device=d1; motoservice_session=s1' }),
    ).toEqual({ device: 'd1', session: 's1', inHeaders: false });
  });

  it("reads the app's from its headers, which win over cookies", async () => {
    expect(
      await credentialsFor({
        'x-motoservice-device': 'd2',
        'x-motoservice-session': 's2',
        cookie: 'motoservice_device=d1; motoservice_session=s1',
      }),
    ).toEqual({ device: 'd2', session: 's2', inHeaders: true });
  });

  it('finds none in a request without them', async () => {
    expect(await credentialsFor({})).toEqual({ inHeaders: false });
  });
});

describe('parseCookies', () => {
  it('keeps the first of two cookies with one name, and skips what is no cookie', () => {
    expect([...parseCookies('a=1; junk; =2; a=3;b = 4 ')]).toEqual([
      ['a', '1'],
      ['b', '4'],
    ]);
  });
});
