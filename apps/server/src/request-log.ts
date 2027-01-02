import type { FastifyRequest, FastifyServerOptions } from 'fastify';

type LoggerOptions = FastifyServerOptions['logger'];

/**
 * LOGGER, with each request logged by its path alone. The query string is left out: a search's
 * terms, such as a client's name or phone number, are personal data (docs/modules/clients.md, The
 * server's request log). A logger turned off stays off.
 */
export function withoutQueryStrings(logger: LoggerOptions): LoggerOptions {
  if (logger === undefined || logger === false) return logger;
  const options = logger === true ? {} : logger;
  return { ...options, serializers: { ...options.serializers, req: requestOf } };
}

/** What the log records of a request: the fields Fastify's own serializer gives, but the query. */
function requestOf(request: FastifyRequest) {
  return {
    method: request.method,
    url: pathOf(request.url),
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket.remotePort,
  };
}

/** URL without its query string. */
export function pathOf(url: string): string {
  const query = url.indexOf('?');
  return query === -1 ? url : url.slice(0, query);
}
