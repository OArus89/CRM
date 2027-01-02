import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { pathOf, withoutQueryStrings } from './request-log.ts';

/** A search for a client's phone number, as the web client sends it. */
const SEARCH = `/api/v1/clients?query=${encodeURIComponent('+7 926 123-45-67')}&archived=true`;

describe('the request log', () => {
  it('records the path of a request without its query string', async () => {
    const lines: string[] = [];
    const app = Fastify({
      logger: withoutQueryStrings({
        stream: {
          write: (line: string) => {
            lines.push(line);
          },
        },
      }),
    });
    app.get('/api/v1/clients', () => ({ items: [], nextCursor: null }));

    const response = await app.inject({ method: 'GET', url: SEARCH });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(lines.map((line) => JSON.parse(line) as unknown)).toContainEqual(
      expect.objectContaining({
        msg: 'incoming request',
        req: expect.objectContaining({ method: 'GET', url: '/api/v1/clients' }) as unknown,
      }),
    );
    // Not the bare digits, which a process id or a time might hold.
    const log = lines.join('');
    for (const secret of ['query', '%2B7', '123-45-67', 'archived']) {
      expect(log).not.toContain(secret);
    }
  });

  it('keeps the logger options given, and a logger turned off', () => {
    const stream = { write: () => undefined };
    const err = (error: Error) => ({ type: error.name, message: error.message, stack: '' });
    const ANY_FUNCTION = expect.any(Function) as unknown;

    expect(withoutQueryStrings(false)).toBe(false);
    expect(withoutQueryStrings(undefined)).toBeUndefined();
    expect(withoutQueryStrings(true)).toEqual({ serializers: { req: ANY_FUNCTION } });
    expect(withoutQueryStrings({ level: 'warn', stream, serializers: { err } })).toEqual({
      level: 'warn',
      stream,
      serializers: { err, req: ANY_FUNCTION },
    });
  });

  it('cuts a URL at its query string', () => {
    expect(pathOf(SEARCH)).toBe('/api/v1/clients');
    expect(pathOf('/api/v1/clients/0194?')).toBe('/api/v1/clients/0194');
    expect(pathOf('/api/v1/meta')).toBe('/api/v1/meta');
  });
});
