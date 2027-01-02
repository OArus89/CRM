import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The network, as each test plays it. client.ts reads the page's origin as it loads, and its
 * untimed client takes fetch then: both are in place before it loads.
 */
const network = vi.hoisted(() => {
  const played: { fetch: (input: Request, init?: RequestInit) => Promise<Response> } = {
    fetch: () => Promise.reject(new Error('The test set no network')),
  };
  Object.assign(globalThis, {
    window: { location: { origin: 'https://crm.test' } },
    fetch: (input: Request, init?: RequestInit) => played.fetch(input, init),
  });
  return played;
});

import { createBackup, restoreBackup } from './backups.ts';
import {
  api,
  call,
  callForNothing,
  eitherSignal,
  isTransient,
  REQUEST_TIMEOUT_MS,
  ServerUnreachableError,
} from './client.ts';
import { createClient, findClientDuplicates, updateClient } from './clients.ts';
import { createService, updateService } from './services.ts';
import { restoreAtSetup, uploadBackupAtSetup } from './setup.ts';
import { addReading, createVehicle, updateVehicle } from './vehicles.ts';
import { updateWorkshopSettings } from './workshop.ts';

/** A request the network holds: as fetch has it, with its signal, and how to answer it. */
interface Held {
  readonly request: Request;
  readonly answer: (response: Response) => void;
}

/**
 * Holds every request until the test answers it, or until its signal aborts, when it fails with
 * the signal's reason, as fetch does.
 */
function holdRequests(): Held[] {
  const held: Held[] = [];
  network.fetch = (input, init) => {
    const request = new Request(input, init);
    return new Promise((resolve, reject) => {
      held.push({ request, answer: resolve });
      const { signal } = request;
      // Every signal here aborts with a DOMException: an AbortError, or a TimeoutError.
      const fail = () => reject(signal.reason as DOMException);
      if (signal.aborted) fail();
      signal.addEventListener('abort', fail, { once: true });
    });
  };
  return held;
}

/** The timeouts the calls asked for, in order, each with the controller that ends it. */
let timeouts: { readonly ms: number; readonly controller: AbortController }[] = [];

beforeEach(() => {
  timeouts = [];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    timeouts.push({ ms, controller });
    return controller.signal;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Ends the Nth timeout asked for, as the browser does once its time is up. */
function timeUp(n = 0): void {
  const timeout = timeouts[n];
  if (timeout === undefined) throw new Error(`No timeout ${n} was asked for`);
  timeout.controller.abort(new DOMException('signal timed out', 'TimeoutError'));
}

/** What PROMISE rejects with; it fails the test if it fulfils. */
function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('It fulfilled');
    },
    (error: unknown) => error,
  );
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the timeout of API calls', () => {
  it('is 30 s', () => {
    expect(REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  it('gives up on a call whose answer never comes, as on a lost connection', async () => {
    const held = holdRequests();
    const saving = updateClient('c1', { version: 1, notes: 'Synthetic notes' });
    expect(timeouts.map(({ ms }) => ms)).toEqual([REQUEST_TIMEOUT_MS]);
    expect(held[0]?.request.signal.aborted).toBe(false);

    timeUp();
    const error = await rejection(saving);
    expect(error).toBeInstanceOf(ServerUnreachableError);
    expect((error as Error).cause).toMatchObject({ name: 'TimeoutError' });
    // Worth sending again, as the forms' retries take it: their input stays, with its key.
    expect(isTransient(error)).toBe(true);
    // The request itself is aborted, so that the browser drops its connection.
    expect(held[0]?.request.signal.aborted).toBe(true);
  });

  it('gives up on an answer whose body stops coming', async () => {
    let reading!: () => void;
    const waitingForMore = new Promise<void>((resolve) => {
      reading = resolve;
    });
    network.fetch = (input, init) => {
      const { signal } = new Request(input, init);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"version":'));
          signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
        // The reader has what came, and waits for more.
        pull: () => reading(),
      });
      return Promise.resolve(
        new Response(body, { headers: { 'content-type': 'application/json' } }),
      );
    };
    const saving = updateClient('c1', { version: 1, notes: 'Synthetic notes' });
    await waitingForMore;
    timeUp();
    const error = await rejection(saving);
    expect(error).toBeInstanceOf(ServerUnreachableError);
    expect((error as Error).cause).toMatchObject({ name: 'TimeoutError' });
  });

  it('passes an answer that comes in time, and the request as it was made', async () => {
    const held = holdRequests();
    const saving = updateClient('c1', { version: 3, notes: 'Synthetic notes' });
    const request = held[0]?.request;
    expect(request?.method).toBe('PATCH');
    expect(request?.url).toBe('https://crm.test/api/v1/clients/c1');
    expect(request?.headers.get('content-type')).toBe('application/json');
    expect(await request?.json()).toEqual({ version: 3, notes: 'Synthetic notes' });

    held[0]?.answer(json({ id: 'c1', version: 4 }));
    await expect(saving).resolves.toEqual({ id: 'c1', version: 4 });
    // The timer still runs out later, with nothing left to abort.
    timeUp();
  });

  it('passes a refusal that comes in time as the refusal', async () => {
    const held = holdRequests();
    const saving = updateClient('c1', { version: 1, notes: 'Synthetic notes' });
    held[0]?.answer(json({ error: { code: 'CONFLICT' } }, 409));
    expect(await rejection(saving)).toMatchObject({ status: 409, code: 'CONFLICT' });
  });

  it('times a call with no content too, such as signing out', async () => {
    holdRequests();
    const signingOut = callForNothing(() => api.POST('/api/v1/auth/sign-out'));
    timeUp();
    expect(await rejection(signingOut)).toBeInstanceOf(ServerUnreachableError);
  });

  it("joins the caller's signal, whose abort cancels the call as an abort", async () => {
    const held = holdRequests();
    const caller = new AbortController();
    const reading = call(() => api.GET('/api/v1/meta', { signal: caller.signal }));
    expect(timeouts).toHaveLength(1);

    caller.abort();
    const error = await rejection(reading);
    // TanStack Query takes an abort for its own cancelling, never for a lost connection.
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe('AbortError');
    expect(error).not.toBeInstanceOf(ServerUnreachableError);
    expect(held[0]?.request.signal.aborted).toBe(true);
  });

  it("times a call whose caller's signal never aborts", async () => {
    holdRequests();
    const caller = new AbortController();
    const reading = call(() => api.GET('/api/v1/meta', { signal: caller.signal }));
    timeUp();
    expect(await rejection(reading)).toBeInstanceOf(ServerUnreachableError);
  });

  it.each([
    ['a new client', () => createClient({ type: 'individual', name: 'Synthetic' }, 'key-1')],
    ['an edited client', () => updateClient('c1', { version: 1 })],
    ["the client form's duplicate check", () => findClientDuplicates({ name: 'Synthetic' })],
    [
      'a new vehicle',
      () => createVehicle({ clientId: 'c1', category: 'motorcycle', make: 'Synthetic' }, 'key-2'),
    ],
    ['an edited vehicle', () => updateVehicle('v1', { version: 1 })],
    [
      'a reading',
      () => addReading('v1', { type: 'mileage', value: 1_000, takenOn: '2026-12-01' }, 'key-3'),
    ],
    [
      'a new service',
      () => createService({ name: 'Synthetic', price: 100_000, unit: 'service' }, 'key-4'),
    ],
    ['an edited service', () => updateService('s1', { version: 1 })],
    ['the print details', () => updateWorkshopSettings({ version: 1, printDetails: 'Synthetic' })],
  ])('times the save of %s', async (_, save) => {
    holdRequests();
    const saving = save();
    expect(timeouts.map(({ ms }) => ms)).toEqual([REQUEST_TIMEOUT_MS]);
    timeUp();
    expect(await rejection(saving)).toBeInstanceOf(ServerUnreachableError);
  });
});

describe('where the browser lacks AbortSignal.any, as Chrome and Edge before 116 do', () => {
  let any: PropertyDescriptor | undefined;
  beforeEach(() => {
    any = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
    Object.defineProperty(AbortSignal, 'any', { value: undefined, configurable: true });
  });
  afterEach(() => {
    if (any !== undefined) Object.defineProperty(AbortSignal, 'any', any);
  });

  it('the signal aborts with the first of the two, and its reason', () => {
    const first = new AbortController();
    const second = new AbortController();
    const either = eitherSignal(first.signal, second.signal);
    expect(either.aborted).toBe(false);

    second.abort(new DOMException('signal timed out', 'TimeoutError'));
    expect(either.aborted).toBe(true);
    expect((either.reason as DOMException).name).toBe('TimeoutError');
    first.abort();
    expect((either.reason as DOMException).name).toBe('TimeoutError');
  });

  it('the signal is aborted at once when one of the two is already', () => {
    const first = new AbortController();
    first.abort();
    const either = eitherSignal(first.signal, new AbortController().signal);
    expect(either.aborted).toBe(true);
    expect((either.reason as DOMException).name).toBe('AbortError');
  });

  it('a save still times out, as on a lost connection', async () => {
    const held = holdRequests();
    const saving = updateClient('c1', { version: 1, notes: 'Synthetic notes' });
    timeUp();
    expect(await rejection(saving)).toBeInstanceOf(ServerUnreachableError);
    expect(held[0]?.request.signal.aborted).toBe(true);
  });

  it("a caller's abort is still an abort", async () => {
    holdRequests();
    const caller = new AbortController();
    const reading = call(() => api.GET('/api/v1/meta', { signal: caller.signal }));
    caller.abort();
    const error = await rejection(reading);
    expect((error as DOMException).name).toBe('AbortError');
  });
});

describe('the calls left out of the timeout', () => {
  it.each([
    ['making a backup now', () => createBackup()],
    ['restoring a backup', () => restoreBackup({ name: 'backup.tar.gz', password: 'synthetic' })],
    ['restoring a backup at the setup', () => restoreAtSetup({ backup: 'backup.tar.gz' })],
  ])('wait for %s for as long as it takes', async (_, job) => {
    const held = holdRequests();
    const waiting = job();
    expect(timeouts).toHaveLength(0);
    expect(held[0]?.request.signal.aborted).toBe(false);

    held[0]?.answer(json({ done: true }));
    await expect(waiting).resolves.toEqual({ done: true });
  });

  it('send a backup file through XMLHttpRequest, whose timeout stays off', () => {
    const uploads: Upload[] = [];
    class Upload {
      /** XMLHttpRequest's own: none unless it is set. */
      timeout = 0;
      responseType = '';
      readonly upload = { addEventListener: () => undefined };
      readonly opened: string[] = [];
      readonly setRequestHeader = () => undefined;
      readonly addEventListener = () => undefined;
      readonly send = () => undefined;
      constructor() {
        uploads.push(this);
      }
      open(method: string, url: string) {
        this.opened.push(method, url);
      }
    }
    vi.stubGlobal('XMLHttpRequest', Upload);
    void uploadBackupAtSetup(new File(['synthetic'], 'backup.tar.gz'), () => undefined);
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.opened).toEqual(['POST', '/api/v1/setup/backups']);
    expect(uploads[0]?.timeout).toBe(0);
    expect(timeouts).toHaveLength(0);
  });
});
