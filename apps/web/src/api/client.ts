import type { paths } from '@motoservice/contracts/openapi-types';
import createClient from 'openapi-fetch';

/**
 * How long an API call waits for the server's whole answer before it gives up, as on a lost
 * connection: a request whose connection hangs, rather than failing, never leaves a form saving
 * for good (architecture §12).
 */
export const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Fetches REQUEST until its whole answer is in, body and all, for at most REQUEST_TIMEOUT_MS. The
 * request's own signal still aborts it, such as TanStack Query's as it cancels a query, and fails
 * it as an abort; the timeout fails it with a TimeoutError, which `call` takes for a lost
 * connection. The timer is AbortSignal.timeout's, which Playwright's clock fakes, so that an E2E
 * test passes the time without waiting for it.
 */
function fetchWithTimeout(request: Request): Promise<Response> {
  // The request's body goes with it, read once: a middleware that wants it later clones it first.
  return fetch(request, {
    signal: eitherSignal(request.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)),
  });
}

/**
 * A signal that aborts with the first of FIRST and SECOND, with its reason: AbortSignal.any's, or
 * one made from both where the browser lacks it, as Chrome and Edge do before version 116.
 */
export function eitherSignal(first: AbortSignal, second: AbortSignal): AbortSignal {
  const any = (
    AbortSignal as { any?: (this: typeof AbortSignal, signals: AbortSignal[]) => AbortSignal }
  ).any;
  if (any !== undefined) return any.call(AbortSignal, [first, second]);
  const either = new AbortController();
  for (const signal of [first, second]) {
    if (signal.aborted) {
      either.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => either.abort(signal.reason), { once: true });
  }
  return either.signal;
}

/**
 * The typed API client; paths and bodies come from the generated openapi.json types. Each call
 * gets REQUEST_TIMEOUT_MS for its answer.
 */
export const api = createClient<paths>({
  baseUrl: window.location.origin,
  fetch: fetchWithTimeout,
});

/**
 * As `api`, with no timeout, for the calls the server answers only once a long job is done, which
 * takes as long as the data is big: making a backup, and restoring one, which the server checks
 * before it answers (architecture §15). A middleware added to `api` belongs here too.
 */
export const untimedApi = createClient<paths>({ baseUrl: window.location.origin });

/**
 * No whole answer: the server or the network is down, or the answer didn't come within
 * REQUEST_TIMEOUT_MS, so a save may or may not have reached the server. The UI shows
 * `ru.app.connection.lost`, or its form's own words.
 */
export class ServerUnreachableError extends Error {
  constructor(options?: ErrorOptions) {
    super('The server could not be reached', options);
    this.name = 'ServerUnreachableError';
  }
}

/**
 * Whether ERROR may pass by itself, so that the request is worth sending again: a lost
 * connection, an answer that never came in time, or a server error. A refusal (4xx) stands until
 * something changes.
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
    // The caller's own abort, such as a query TanStack Query cancels, stays an abort. Anything
    // else kept the whole answer from coming: the network, or the timeout's TimeoutError, after
    // which the request may have reached the server all the same.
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
