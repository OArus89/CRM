import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * Where a client keeps its device credential and session token (architecture §10). A browser
 * keeps them in cookies that its scripts can't read; the app, which has no cookie jar, sends them
 * in headers.
 */
export const DEVICE_COOKIE = 'motoservice_device';
export const SESSION_COOKIE = 'motoservice_session';
export const DEVICE_HEADER = 'x-motoservice-device';
export const SESSION_HEADER = 'x-motoservice-session';

/**
 * How long a browser keeps the device cookie: 400 days, the most Chrome and Edge keep any cookie.
 * Each sign-in sets it again, so that a PC in use stays paired.
 */
export const DEVICE_COOKIE_MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000;

export interface Credentials {
  readonly device: string | undefined;
  readonly session: string | undefined;
  /**
   * Whether they came in headers, from the app, rather than in cookies, from a browser: either of
   * the app's headers marks a request as the app's, though it lacks the other.
   */
  readonly inHeaders: boolean;
}

/** The credentials a request carries. Headers win over cookies. */
export function credentialsOf(request: FastifyRequest): Credentials {
  const deviceHeader = header(request, DEVICE_HEADER);
  const sessionHeader = header(request, SESSION_HEADER);
  if (deviceHeader !== undefined || sessionHeader !== undefined) {
    return { device: deviceHeader, session: sessionHeader, inHeaders: true };
  }
  const cookies = parseCookies(header(request, 'cookie'));
  return {
    device: cookies.get(DEVICE_COOKIE),
    session: cookies.get(SESSION_COOKIE),
    inHeaders: false,
  };
}

function header(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** The cookies of a Cookie header. The values the server sets are base64url, never quoted. */
export function parseCookies(cookieHeader: string | undefined): ReadonlyMap<string, string> {
  const cookies = new Map<string, string>();
  for (const pair of cookieHeader?.split(';') ?? []) {
    const separator = pair.indexOf('=');
    const name = pair.slice(0, Math.max(separator, 0)).trim();
    // The first one wins, as browsers send the most specific cookie first.
    if (name !== '' && !cookies.has(name)) cookies.set(name, pair.slice(separator + 1).trim());
  }
  return cookies;
}

/**
 * Sets a cookie that only the server sees: never sent in plain HTTP, never to another site, and
 * out of reach of the page's scripts.
 */
export function setCookie(
  reply: FastifyReply,
  name: string,
  value: string,
  maxAgeMs: number,
): void {
  const attributes = `Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}; HttpOnly; Secure; SameSite=Strict`;
  // Fastify adds a Set-Cookie header to those already set, rather than replacing them.
  void reply.header('set-cookie', [`${name}=${value}; ${attributes}`]);
}

/** Tells the browser to drop a cookie. */
export function clearCookie(reply: FastifyReply, name: string): void {
  setCookie(reply, name, '', 0);
}
