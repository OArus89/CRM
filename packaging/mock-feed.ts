// CI only (packaging/linux/test-update.sh): a local stand-in for the GitHub API, serving a folder
// the way the github feed reads releases (architecture §8, Feeds). A channel's manifest is an asset
// of its rolling release, every asset sits behind a redirect to a file host, and the API answers
// only with the token.
//   node packaging/mock-feed.ts --port 9080 --dir FEED --token TOKEN
// The feed URL is then http://127.0.0.1:9080/repos/test. FEED holds canary.json, stable.json and
// the tarballs they name, as http://127.0.0.1:9080/repos/test/releases/assets/<file name>.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { parseArgs } from 'node:util';

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const RELEASE = /^\/repos\/test\/releases\/tags\/channel-(canary|stable)$/;
const ASSET = /^\/repos\/test\/releases\/assets\/([^/]+)$/;
const FILE = /^\/files\/([^/]+)$/;

export type MockFeed = { readonly url: string; close(): Promise<void> };

export async function startMockFeed(options: {
  readonly port: number;
  readonly dir: string;
  readonly token: string;
  readonly log?: (line: string) => void;
}): Promise<MockFeed> {
  let origin = '';
  const isFile = async (name: string): Promise<boolean> =>
    NAME.test(name) &&
    (await stat(path.join(options.dir, name)).catch(() => undefined))?.isFile() === true;

  const server = http.createServer((request, response) => {
    const reply = async (): Promise<number> => {
      const url = request.url ?? '';
      if (
        url.startsWith('/repos/') &&
        request.headers.authorization !== `Bearer ${options.token}`
      ) {
        response.writeHead(401).end();
        return 401;
      }
      if (url === '/repos/test') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ full_name: 'test', private: true }));
        return 200;
      }
      const release = RELEASE.exec(url);
      if (release !== null) {
        const name = `${release[1]}.json`;
        if (!(await isFile(name))) {
          response.writeHead(404).end();
          return 404;
        }
        const assets = [{ name, url: `${origin}/repos/test/releases/assets/${name}` }];
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ tag_name: `channel-${release[1]}`, assets }));
        return 200;
      }
      const asset = ASSET.exec(url);
      if (asset !== null && (await isFile(asset[1] ?? ''))) {
        response.writeHead(302, { location: `${origin}/files/${asset[1]}` }).end();
        return 302;
      }
      const file = FILE.exec(url);
      if (file !== null && (await isFile(file[1] ?? ''))) {
        response.writeHead(200, { 'content-type': 'application/octet-stream' });
        createReadStream(path.join(options.dir, file[1] ?? '')).pipe(response);
        return 200;
      }
      response.writeHead(404).end();
      return 404;
    };
    reply().then(
      (status) => options.log?.(`${request.method} ${request.url} ${status}`),
      (error: unknown) => {
        options.log?.(`${request.method} ${request.url} failed: ${String(error)}`);
        response.destroy();
      },
    );
  });
  await new Promise<void>((resolve) => server.listen(options.port, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `${origin}/repos/test`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      port: { type: 'string' },
      dir: { type: 'string' },
      token: { type: 'string' },
    },
  });
  if (!values.port || !values.dir || !values.token) {
    throw new Error('usage: mock-feed.ts --port PORT --dir FEED --token TOKEN');
  }
  const feed = await startMockFeed({
    port: Number(values.port),
    dir: values.dir,
    token: values.token,
    log: (line) => console.log(line),
  });
  console.log(`Serving ${values.dir} as ${feed.url}`);
}
