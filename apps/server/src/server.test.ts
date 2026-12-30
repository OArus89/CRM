import { errorResponse, metaResponse } from '@motoservice/contracts';
import { X509Certificate } from 'node:crypto';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migratedDatabase } from '@motoservice/api/testing';
import type { HostProfile } from './host/index.ts';
import { startServer, type RunningServer } from './server.ts';
import { DEFAULT_FEED_URL } from './updates/feed.ts';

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

const profile = (dataDir: string, appDir = path.join(dataDir, 'no-app')): HostProfile => ({
  name: 'development',
  dataDir,
  webDir: path.join(dataDir, 'no-web-client'),
  appDir,
  config: {
    httpsPort: 0,
    bootstrapPort: 0,
    listen: '127.0.0.1',
    channel: 'stable',
    feedUrl: DEFAULT_FEED_URL,
    updateCheckMinutes: 240,
  },
});

const start = (dataDir: string, appDir?: string) =>
  startServer({
    profile: profile(dataDir, appDir),
    database: migratedDatabase(),
    serverVersion: '1.4.0-canary.7',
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
    const meta = metaResponse.parse(JSON.parse(response.body.toString('utf8')));
    expect(meta).toMatchObject({ serverVersion: '1.4.0-canary.7', latestAppVersionCode: null });
    expect(meta).not.toHaveProperty('latestAppVersionName');
    expect(meta).not.toHaveProperty('latestAppSha256');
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
    // Line breaks may fall only between the fingerprint's bytes.
    expect(html.replaceAll(':<wbr>', ':')).toContain(server.caFingerprint);
    expect(html).toContain(`https://127.0.0.1:${server.httpsPort}/`);
  });

  it('shows no pairing QR code while the server listens on loopback only', async () => {
    const response = await get(`http://127.0.0.1:${server.bootstrapPort}/`);

    expect(response.body.toString('utf8')).not.toContain('<svg');
  });

  it('offers the CA certificate for download', async () => {
    const response = await get(`http://127.0.0.1:${server.bootstrapPort}/ca.crt`);

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('application/x-x509-ca-cert');
    expect(new X509Certificate(response.body).fingerprint256).toBe(server.caFingerprint);
  });
});

describe('the app', () => {
  const apk = Buffer.from('not really an APK, but bytes all the same');
  const sha256 = createHash('sha256').update(apk).digest('hex');
  let withApp: RunningServer;
  let appDataDir: string;

  beforeAll(async () => {
    appDataDir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-server-app-'));
    const appDir = path.join(appDataDir, 'app');
    await mkdir(appDir);
    await writeFile(path.join(appDir, 'motoservice.apk'), apk);
    await writeFile(
      path.join(appDir, 'app.json'),
      JSON.stringify({
        versionName: '1.4.0-canary.7',
        versionCode: 10_400_007,
        sha256,
        size: apk.length,
      }),
    );
    withApp = await start(path.join(appDataDir, 'data'), appDir);
  });

  afterAll(async () => {
    await withApp.close();
    await rm(appDataDir, { recursive: true, force: true });
  });

  it('tells phones its version code in meta', async () => {
    const response = await get(
      `https://127.0.0.1:${withApp.httpsPort}/api/v1/meta`,
      withApp.caCertificatePem,
    );

    expect(metaResponse.parse(JSON.parse(response.body.toString('utf8')))).toMatchObject({
      latestAppVersionCode: 10_400_007,
      latestAppVersionName: '1.4.0-canary.7',
      latestAppSha256: sha256,
    });
  });

  it('serves the APK on the HTTPS origin and on the bootstrap server', async () => {
    for (const response of [
      await get(
        `https://127.0.0.1:${withApp.httpsPort}/app/motoservice.apk`,
        withApp.caCertificatePem,
      ),
      await get(`http://127.0.0.1:${withApp.bootstrapPort}/motoservice.apk`),
    ]) {
      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toBe('application/vnd.android.package-archive');
      expect(response.headers['content-disposition']).toBe(
        'attachment; filename="motoservice-1.4.0-canary.7.apk"',
      );
      expect(response.body.equals(apk)).toBe(true);
    }
  });

  it('offers it on the bootstrap page with its version and SHA-256', async () => {
    const html = (await get(`http://127.0.0.1:${withApp.bootstrapPort}/`)).body.toString('utf8');

    expect(html).toContain('href="/motoservice.apk"');
    expect(html).toContain('1.4.0-canary.7');
    expect(html.replaceAll(' ', '')).toContain(sha256);
  });

  it('is not found where the release carries none', async () => {
    const https = await get(
      `https://127.0.0.1:${server.httpsPort}/app/motoservice.apk`,
      server.caCertificatePem,
    );
    const bootstrap = await get(`http://127.0.0.1:${server.bootstrapPort}/motoservice.apk`);
    const html = (await get(`http://127.0.0.1:${server.bootstrapPort}/`)).body.toString('utf8');

    expect([https.status, bootstrap.status]).toEqual([404, 404]);
    expect(html).not.toContain('motoservice.apk');
  });
});

describe('workshop CA on disk', () => {
  it('is kept across restarts', async () => {
    const before = server.caFingerprint;
    await server.close();
    server = await start(dataDir);

    expect(server.caFingerprint).toBe(before);
  });
});
