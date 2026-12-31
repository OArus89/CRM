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

/**
 * Whether ERROR may pass by itself, so that the request is worth sending again: a lost
 * connection, or a server error. A refusal (4xx) stands until something changes.
 */
export function isTransient(error: unknown): boolean {
  return (
    error instanceof ServerUnreachableError ||
    (error instanceof ServerResponseError && error.status >= 500)
  );
}

/** The server answered with an error; `code` is its machine-readable error code. */
export class ServerResponseError extends Error {
  readonly status: number;
  readonly code: string;
  /** How long the server asks the client to wait, from Retry-After, such as after many tries. */
  readonly retryAfterSeconds: number | undefined;

  constructor(status: number, code: string, retryAfterSeconds?: number) {
    super(`The server answered ${status} ${code}`);
    this.name = 'ServerResponseError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Whether ERROR is the server's answer CODE. */
export function isRefusal(error: unknown, code: string): error is ServerResponseError {
  return error instanceof ServerResponseError && error.code === code;
}

/**
 * Whether ERROR says the request came without a live session, or from a PC that isn't paired:
 * then the sign-in gate takes over, whatever made the request.
 */
export function endsSession(error: unknown): boolean {
  return isRefusal(error, 'UNAUTHENTICATED') || isRefusal(error, 'DEVICE_NOT_PAIRED');
}

type FetchResult<T> = { data?: T; error?: unknown; response: Response };

/**
 * Runs one API call and returns its data, or throws ServerUnreachableError or
 * ServerResponseError, so that a failure can never pass for a success.
 */
export async function call<T>(request: () => Promise<FetchResult<T>>): Promise<T> {
  const result = await send(request);
  if (result.response.ok && result.data !== undefined) return result.data;
  throw refusal(result);
}

/** As `call`, for an API call that answers with no content, such as signing out. */
export async function callForNothing(request: () => Promise<FetchResult<unknown>>): Promise<void> {
  const result = await send(request);
  if (!result.response.ok) throw refusal(result);
}

async function send<T>(request: () => Promise<FetchResult<T>>): Promise<FetchResult<T>> {
  try {
    return await request();
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ServerUnreachableError({ cause: error });
  }
}

function refusal({ response, error }: FetchResult<unknown>): ServerResponseError {
  return refusalOf(response.status, error, response.headers.get('retry-after'));
}

/** The server's error answer: its STATUS, its BODY, and its Retry-After header, if any. */
export function refusalOf(
  status: number,
  body: unknown,
  retryAfter: string | null,
): ServerResponseError {
  return new ServerResponseError(
    status,
    errorCode(body),
    retryAfter !== null && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined,
  );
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
