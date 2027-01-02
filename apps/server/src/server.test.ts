import { errorResponse, metaResponse, pairingCode } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { X509Certificate } from 'node:crypto';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addDevice,
  addUser,
  addWorkshop,
  credentialHeaders,
  migratedDatabase,
  openSession,
} from '@motoservice/api/testing';
import type { Sqlite } from '@motoservice/db';
import type { HostProfile } from './host/index.ts';
import { pairingQrText } from './pairing-qr.ts';
import { pairingInfo, startServer, type RunningServer } from './server.ts';
import { DEFAULT_FEED_URL } from './updates/feed.ts';

type Response = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };

/** A callback that collects a response and settles RESOLVE with it. */
function collect(resolve: (response: Response) => void) {
  return (response: http.IncomingMessage) => {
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
}

function get(url: string, ca?: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = url.startsWith('https:')
      ? https.get(url, { ca }, collect(resolve))
      : http.get(url, collect(resolve));
    request.on('error', reject);
  });
}

function post(
  url: string,
  ca: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const request = https.request(
      url,
      {
        method: 'POST',
        ca,
        headers: {
          ...headers,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        },
      },
      collect(resolve),
    );
    request.on('error', reject);
    request.end(payload);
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

const start = (dataDir: string, appDir?: string, database: Sqlite = migratedDatabase()) =>
  startServer({
    profile: profile(dataDir, appDir),
    database,
    serverVersion: '1.4.0-canary.7',
    logger: false,
  });

let dataDir: string;
let server: RunningServer;
/** The headers of an owner signed in on a paired PC of the server's workshop. */
let owner: Record<string, string>;

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-server-'));
  const database = migratedDatabase();
  const workshopId = addWorkshop(database);
  const userId = await addUser(database, workshopId, { login: 'owner', presets: ['owner'] });
  const device = addDevice(database, workshopId);
  // The server keeps real time, so the session starts now: one from TEST_NOW would go idle
  // 12 hours after it.
  owner = credentialHeaders(
    device,
    openSession(database, { workshopId, userId, deviceId: device.id, at: Date.now() }),
  );
  server = await start(dataDir, undefined, database);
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

  it("shows no pairing QR code: phones pair with the owner's code (#32)", async () => {
    const html = (await get(`http://127.0.0.1:${server.bootstrapPort}/`)).body.toString('utf8');

    expect(html).toContain(ru.bootstrap.phoneIntro);
    expect(html).not.toContain('<svg');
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

describe('pairing codes', () => {
  it('carry the CA of this server, and no address while it listens on loopback only', async () => {
    const response = await post(
      `https://127.0.0.1:${server.httpsPort}/api/v1/devices/pairing-codes`,
      server.caCertificatePem,
      owner,
      { kind: 'phone' },
    );

    expect(response.status).toBe(200);
    expect(pairingCode.parse(JSON.parse(response.body.toString('utf8')))).toMatchObject({
      kind: 'phone',
      caFingerprint: server.caFingerprint,
      bootstrapUrl: null,
      qrText: null,
    });
  });

  it('lead to the bootstrap page at the likeliest LAN address, with the code in the QR code', () => {
    const hosts = ['192.168.1.10', '10.0.0.5', 'workshop.local'];

    const info = pairingInfo(hosts, 8443, 8088, 'AB:CD');

    expect(info.bootstrapUrl).toBe('http://192.168.1.10:8088/');
    expect(info.qrText('7KQ4-M2XD')).toBe(
      pairingQrText({
        hosts: ['192.168.1.10', '10.0.0.5', 'workshop.local'],
        httpsPort: 8443,
        bootstrapPort: 8088,
        caFingerprint: 'AB:CD',
        code: '7KQ4-M2XD',
      }),
    );
    expect(info.qrText('7KQ4-M2XD')).toContain('&c=7KQ4-M2XD');
  });

  it("leave out port 80, the scheme's own (#70)", () => {
    expect(pairingInfo(['192.168.1.236'], 443, 80, 'AB:CD').bootstrapUrl).toBe(
      'http://192.168.1.236/',
    );
  });

  it('write an IPv6 address in brackets', () => {
    expect(pairingInfo(['fd00::10'], 8443, 8088, 'AB:CD').bootstrapUrl).toBe(
      'http://[fd00::10]:8088/',
    );
  });

  it('carry only the CA on a server with no LAN address', () => {
    const info = pairingInfo([], 8443, 8088, 'AB:CD');

    expect([info.caFingerprint, info.bootstrapUrl, info.qrText('7KQ4-M2XD')]).toEqual([
      'AB:CD',
      null,
      null,
    ]);
  });
});

describe('the request log', () => {
  it('records the path of each request, never its query string, whatever the path', async () => {
    const logDataDir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-server-log-'));
    const lines: string[] = [];
    const logged = await startServer({
      profile: profile(logDataDir),
      database: migratedDatabase(),
      serverVersion: '1.4.0-canary.7',
      logger: {
        stream: {
          write: (line: string) => {
            lines.push(line);
          },
        },
      },
    });
    // A search for a phone number, on the API, on a path it doesn't know, and on each server's
    // unknown paths, which no handler of the server's own logs.
    const query = `?query=${encodeURIComponent('+7 926 123-45-67')}`;
    const https = `https://127.0.0.1:${logged.httpsPort}`;
    const bootstrap = `http://127.0.0.1:${logged.bootstrapPort}`;
    try {
      const statuses = [
        (await get(`${https}/api/v1/clients${query}`, logged.caCertificatePem)).status,
        (await get(`${https}/api/v1/missing${query}`, logged.caCertificatePem)).status,
        (await get(`${https}/clients${query}`, logged.caCertificatePem)).status,
        (await get(`${bootstrap}/missing${query}`)).status,
        (await get(`${bootstrap}/${query}`)).status,
      ];
      // The first is unpaired, but logged all the same.
      expect(statuses).toEqual([401, 404, 404, 404, 200]);
    } finally {
      await logged.close();
      await rm(logDataDir, { recursive: true, force: true });
    }

    const requests = lines
      .map((line) => JSON.parse(line) as { msg?: string; req?: { url?: string } })
      .filter((entry) => entry.msg === 'incoming request')
      .map((entry) => entry.req?.url);
    expect(requests).toEqual(['/api/v1/clients', '/api/v1/missing', '/clients', '/missing', '/']);
    const log = lines.join('');
    for (const secret of ['query=', '%2B7', '123-45-67']) expect(log).not.toContain(secret);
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
