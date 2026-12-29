import type { paths } from '@motoservice/contracts/openapi-types';
import createClient from 'openapi-fetch';

/** The typed API client; paths and bodies come from the generated openapi.json types. */
export const api = createClient<paths>({ baseUrl: window.location.origin });

/** No response at all: the server or the network is down. The UI shows `ru.app.connection.lost`. */
export class ServerUnreachableError extends Error {
  constructor(options?: ErrorOptions) {
    super('The server could not be reached', options);
    this.name = 'ServerUnreachableError';
  }
}

/** The server answered with an error; `code` is its machine-readable error code. */
export class ServerResponseError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(`The server answered ${status} ${code}`);
    this.name = 'ServerResponseError';
    this.status = status;
    this.code = code;
  }
}

type FetchResult<T> = { data?: T; error?: unknown; response: Response };

/**
 * Runs one API call and returns its data, or throws ServerUnreachableError or
 * ServerResponseError, so that a failure can never pass for a success.
 */
export async function call<T>(request: () => Promise<FetchResult<T>>): Promise<T> {
  let result: FetchResult<T>;
  try {
    result = await request();
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ServerUnreachableError({ cause: error });
  }
  if (result.response.ok && result.data !== undefined) return result.data;
  throw new ServerResponseError(result.response.status, errorCode(result.error));
}

function errorCode(body: unknown): string {
  if (typeof body === 'object' && body !== null && 'error' in body) {
    const { error } = body;
    if (typeof error === 'object' && error !== null && 'code' in error) {
      return typeof error.code === 'string' ? error.code : 'UNKNOWN';
    }
  }
  return 'UNKNOWN';
}
