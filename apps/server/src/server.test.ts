import { errorResponse, metaResponse } from '@motoservice/contracts';
import { X509Certificate } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HostProfile } from './host/index.ts';
import { startServer, type RunningServer } from './server.ts';

type Response = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };

function get(url: string, ca?: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const callback = (response: http.IncomingMessage) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () =>
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks),
        }),
      );
    };
    const request = url.startsWith('https:')
      ? https.get(url, { ca }, callback)
      : http.get(url, callback);
    request.on('error', reject);
  });
}

const profile = (dataDir: string): HostProfile => ({
  name: 'development',
  dataDir,
  config: { httpsPort: 0, bootstrapPort: 0, listen: '127.0.0.1' },
});

const start = (dataDir: string) =>
  startServer({
    profile: profile(dataDir),
    serverVersion: '1.4.0-canary.7',
    latestAppVersionCode: null,
    logger: false,
  });

let dataDir: string;
let server: RunningServer;

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-server-'));
  server = await start(dataDir);
});

afterAll(async () => {
  await server.close();
  await rm(dataDir, { recursive: true, force: true });
});

describe('HTTPS server', () => {
  it('serves the API with a certificate that chains to the workshop CA', async () => {
    const response = await get(
      `https://127.0.0.1:${server.httpsPort}/api/v1/meta`,
      server.caCertificatePem,
    );

    expect(response.status).toBe(200);
    expect(metaResponse.parse(JSON.parse(response.body.toString('utf8')))).toMatchObject({
      serverVersion: '1.4.0-canary.7',
      latestAppVersionCode: null,
    });
  });

  it('is refused by a client that does not trust the workshop CA', async () => {
    await expect(get(`https://127.0.0.1:${server.httpsPort}/api/v1/meta`)).rejects.toThrow();
  });

  it('answers unknown routes with an Error body', async () => {
    const response = await get(
      `https://127.0.0.1:${server.httpsPort}/api/v1/missing`,
      server.caCertificatePem,
    );

    expect(response.status).toBe(404);
    expect(errorResponse.parse(JSON.parse(response.body.toString('utf8'))).error.code).toBe(
      'NOT_FOUND',
    );
  });
});

describe('bootstrap server', () => {
  it('serves the page with the CA fingerprint and the HTTPS address over plain HTTP', async () => {
    const response = await get(`http://127.0.0.1:${server.bootstrapPort}/`);
    const html = response.body.toString('utf8');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(html).toContain(server.caFingerprint);
    expect(html).toContain(`https://127.0.0.1:${server.httpsPort}/`);
  });

  it('offers the CA certificate for download', async () => {
    const response = await get(`http://127.0.0.1:${server.bootstrapPort}/ca.crt`);

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('application/x-x509-ca-cert');
    expect(new X509Certificate(response.body).fingerprint256).toBe(server.caFingerprint);
  });
});

describe('workshop CA on disk', () => {
  it('is kept across restarts', async () => {
    const before = server.caFingerprint;
    await server.close();
    server = await start(dataDir);

    expect(server.caFingerprint).toBe(before);
  });

  it('is never silently replaced when half of it is missing', async () => {
    const broken = await mkdtemp(path.join(os.tmpdir(), 'motoservice-broken-'));
    try {
      await mkdir(path.join(broken, 'tls'));
      await writeFile(path.join(broken, 'tls', 'ca.crt'), server.caCertificatePem);

      await expect(start(broken)).rejects.toThrow('Incomplete workshop CA');
    } finally {
      await rm(broken, { recursive: true, force: true });
    }
  });
});
