import { describe, expect, it, vi } from 'vitest';
import { CircuitBreaker } from './circuitBreaker';
import { createVendorClient, VendorError } from './vendorClient';

const QUOTE = { quoteId: 'q-1', commissionRate: 0.0065, totalCommission: 3250 };
const REQ = { loanAmount: 500_000, loanTermInMonths: 360, riskBand: 'MEDIUM' } as const;

type Step = number | 'hang' | 'network' | { body: unknown };

// A fake vendor that plays a script, one step per call, and records what it was sent.
function scriptedFetch(...steps: Step[]) {
  const calls: RequestInit[] = [];
  const fn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    calls.push(init!);
    const step = steps[calls.length - 1] ?? 200;
    if (step === 'network') throw new TypeError('fetch failed');
    if (step === 'hang') {
      // Never answers; only the AbortSignal timeout ends it.
      return new Promise<Response>((_, reject) =>
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)),
      );
    }
    if (typeof step === 'number') {
      return new Response(JSON.stringify(step === 200 ? QUOTE : { error: 'x' }), { status: step });
    }
    return new Response(JSON.stringify(step.body), { status: 200 });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

function client(fetchFn: typeof fetch, overrides = {}) {
  const sleeps: number[] = [];
  const c = createVendorClient({
    baseUrl: 'http://vendor.test',
    apiKey: 'secret-key',
    timeoutMs: 20,
    maxRetries: 2,
    fetch: fetchFn,
    sleep: async (ms) => void sleeps.push(ms),
    rng: () => 0,
    log: () => {},
    ...overrides,
  });
  return { c, sleeps };
}

const header = (init: RequestInit, name: string) => (init.headers as Record<string, string>)[name];

describe('vendor client', () => {
  it('sends the api-key, the contract body and a request id', async () => {
    const { fn, calls } = scriptedFetch(200);
    expect(await client(fn).c.getQuote(REQ, 'req-1')).toEqual(QUOTE);
    expect(header(calls[0]!, 'api-key')).toBe('secret-key');
    expect(header(calls[0]!, 'x-request-id')).toBe('req-1');
    expect(JSON.parse(calls[0]!.body as string)).toEqual(REQ);
  });

  it('keeps a path prefix in the vendor base URL', async () => {
    const { fn } = scriptedFetch(200);
    await client(fn, { baseUrl: 'https://vendor.test/sandbox/' }).c.getQuote(REQ, 'r');
    expect(vi.mocked(fn).mock.calls[0]![0]).toBe('https://vendor.test/sandbox/v1/commission-quotes');
  });

  it('retries transient 5xx with backoff, reusing one Idempotency-Key', async () => {
    const { fn, calls } = scriptedFetch(503, 500, 200);
    const { c, sleeps } = client(fn);
    expect(await c.getQuote(REQ, 'r')).toEqual(QUOTE);
    expect(calls).toHaveLength(3);
    const keys = calls.map((init) => header(init, 'idempotency-key'));
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(sleeps).toEqual([200, 400]);
  });

  it('gives up after maxRetries + 1 attempts as "unavailable"', async () => {
    const { fn, calls } = scriptedFetch(500, 500, 500, 200);
    await expect(client(fn).c.getQuote(REQ, 'r')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(calls).toHaveLength(3);
  });

  it.each([400, 401, 403, 422])('does not retry a %s; it is reported as "rejected"', async (status) => {
    const { fn, calls } = scriptedFetch(status);
    await expect(client(fn).c.getQuote(REQ, 'r')).rejects.toMatchObject({ kind: 'rejected' });
    expect(calls).toHaveLength(1);
  });

  it('times out a hanging vendor and reports "timeout" once every attempt has timed out', async () => {
    const { fn, calls } = scriptedFetch('hang', 'hang', 'hang');
    await expect(client(fn).c.getQuote(REQ, 'r')).rejects.toMatchObject({ kind: 'timeout' });
    expect(calls).toHaveLength(3);
  });

  it('recovers when a timeout or network error is followed by success', async () => {
    const { fn } = scriptedFetch('hang', 'network', 200);
    expect(await client(fn).c.getQuote(REQ, 'r')).toEqual(QUOTE);
  });

  it.each([{ body: { quoteId: 'q' } }, { body: 'not json at all' }, { body: { ...QUOTE, totalCommission: '3250' } }])(
    'rejects a 200 that breaks the contract: %j',
    async (step) => {
      const { fn } = scriptedFetch(step);
      const err = await client(fn).c.getQuote(REQ, 'r').catch((e) => e);
      expect(err).toBeInstanceOf(VendorError);
      expect(err.kind).toBe('bad_response');
    },
  );

  it('never logs the api key', async () => {
    const entries: unknown[] = [];
    const { fn } = scriptedFetch(503, 'network', 'hang');
    await client(fn, { log: (e: unknown) => entries.push(e) }).c.getQuote(REQ, 'r').catch(() => {});
    expect(entries).toHaveLength(3);
    expect(JSON.stringify(entries)).not.toContain('secret-key');
  });

  it('passes redirect: "error" so api-key can never be forwarded across redirects', async () => {
    const { fn, calls } = scriptedFetch(200);
    await client(fn).c.getQuote(REQ, 'req-redirect');
    expect(calls[0]!.redirect).toBe('error');
  });

  it('forwards W3C traceparent when supplied', async () => {
    const { fn, calls } = scriptedFetch(200);
    const tp = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    await client(fn).c.getQuote(REQ, 'req-tp', { traceparent: tp });
    expect(header(calls[0]!, 'traceparent')).toBe(tp);
  });

  it('classifies a stalled 200 body read as timeout and retries with the same Idempotency-Key', async () => {
    const keys: string[] = [];
    let attempt = 0;
    const fn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      attempt += 1;
      keys.push(header(init!, 'idempotency-key')!);
      if (attempt < 3) {
        const err = new DOMException('Body timed out', 'TimeoutError');
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          body: null,
          text: async () => {
            throw err;
          },
        } as unknown as Response;
      }
      return new Response(JSON.stringify(QUOTE), { status: 200 });
    }) as unknown as typeof fetch;

    const quote = await client(fn).c.getQuote(REQ, 'req-stall');
    expect(quote).toEqual(QUOTE);
    expect(attempt).toBe(3);
    expect(new Set(keys).size).toBe(1);
  });

  it('cancels non-2xx response bodies to avoid connection leaks', async () => {
    const cancels = [vi.fn(async () => {}), vi.fn(async () => {})];
    let i = 0;
    const fn = vi.fn(async () => {
      const cancel = cancels[i++]!;
      return {
        ok: false,
        status: i === 1 ? 503 : 401,
        headers: new Headers(),
        body: { cancel },
      } as unknown as Response;
    }) as unknown as typeof fetch;

    await expect(client(fn).c.getQuote(REQ, 'req-cancel')).rejects.toMatchObject({ kind: 'rejected' });
    expect(cancels[0]).toHaveBeenCalledTimes(1);
    expect(cancels[1]).toHaveBeenCalledTimes(1);
  });

  it.each([408, 409, 429])('retries transient %i responses', async (status) => {
    const { fn, calls } = scriptedFetch(status, 200);
    expect(await client(fn).c.getQuote(REQ, 'req-retry')).toEqual(QUOTE);
    expect(calls).toHaveLength(2);
  });

  it('honours integer Retry-After header capped at 2000ms', async () => {
    let i = 0;
    const fn = vi.fn(async () => {
      i += 1;
      if (i === 1) return new Response('{}', { status: 503, headers: { 'retry-after': '1' } });
      if (i === 2) return new Response('{}', { status: 429, headers: { 'retry-after': '30' } });
      return new Response(JSON.stringify(QUOTE), { status: 200 });
    }) as unknown as typeof fetch;

    const { c, sleeps } = client(fn);
    expect(await c.getQuote(REQ, 'req-ra')).toEqual(QUOTE);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it('stops retrying once the whole-call budget is exhausted', async () => {
    let now = 1_000;
    const { fn, calls } = scriptedFetch(503, 503, 200);
    const { c } = client(fn, {
      totalBudgetMs: 250,
      now: () => now,
      sleep: async (ms: number) => {
        now += ms;
      },
    });
    // Attempt 1 fails -> sleeps 200ms (now=1200) -> Attempt 2 fails -> next sleep 400ms exceeds remaining 50ms budget
    await expect(c.getQuote(REQ, 'req-budget')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(calls).toHaveLength(2);
  });

  it('opens the circuit breaker after threshold consecutive failures and recovers via half-open probe', async () => {
    let now = 10_000;
    const breaker = new CircuitBreaker({ failureThreshold: 2, openMs: 5_000, now: () => now });
    const { fn, calls } = scriptedFetch(503, 503, 200);
    const { c } = client(fn, { maxRetries: 0, circuitBreaker: breaker });

    await expect(c.getQuote(REQ, 'r1')).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(c.getQuote(REQ, 'r2')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(calls).toHaveLength(2);

    // Circuit is now open: fast-fails with zero vendor calls
    const err = await c.getQuote(REQ, 'r3').catch((e) => e);
    expect(err).toBeInstanceOf(VendorError);
    expect(err.kind).toBe('circuit_open');
    expect(err.retryAfterSeconds).toBe(5);
    expect(calls).toHaveLength(2);

    // Advance past openMs -> half-open probe succeeds and closes circuit
    now += 5_000;
    expect(await c.getQuote(REQ, 'r4')).toEqual(QUOTE);
    expect(calls).toHaveLength(3);
  });

  it('re-opens immediately if the half-open probe fails and blocks concurrent probes', () => {
    let now = 1_000;
    const breaker = new CircuitBreaker({ failureThreshold: 1, openMs: 2_000, now: () => now });
    breaker.recordFailure();
    expect(breaker.getState()).toBe('open');

    now += 2_000;
    expect(breaker.allowRequest()).toEqual({ allowed: true });
    expect(breaker.getState()).toBe('half-open');
    // Second concurrent caller while probe is in flight is blocked
    expect(breaker.allowRequest()).toEqual({ allowed: false, retryAfterSeconds: 1 });

    // Probe fails -> immediately re-opens
    breaker.recordFailure();
    expect(breaker.getState()).toBe('open');
    expect(breaker.allowRequest()).toEqual({ allowed: false, retryAfterSeconds: 2 });

    // Releasing a non-transient probe frees the slot
    now += 2_000;
    expect(breaker.allowRequest()).toEqual({ allowed: true });
    breaker.releaseProbe();
    expect(breaker.allowRequest()).toEqual({ allowed: true });
  });

  it('aborts promptly when the caller AbortSignal fires', async () => {
    const ac = new AbortController();
    const { fn, calls } = scriptedFetch('hang');
    const promise = client(fn, { timeoutMs: 5_000 }).c.getQuote(REQ, 'req-abort', { signal: ac.signal });
    ac.abort();
    await expect(promise).rejects.toMatchObject({ kind: 'unavailable' });
    expect(calls).toHaveLength(1);
  });

  it('checks vendor health via GET /healthz with api-key', async () => {
    const okFn = vi.fn(async () => new Response('{"status":"ok"}', { status: 200 })) as unknown as typeof fetch;
    const failFn = vi.fn(async () => {
      throw new TypeError('connect ECONNREFUSED');
    }) as unknown as typeof fetch;
    const ac = new AbortController();
    expect(await client(okFn).c.checkHealth(ac.signal)).toBe(true);
    expect(await client(failFn).c.checkHealth()).toBe(false);
  });

  it('rejects raw non-JSON text on 200 as bad_response and ignores non-numeric Retry-After', async () => {
    const rawTextFn = vi.fn(async () => new Response('<html>oops</html>', { status: 200 })) as unknown as typeof fetch;
    await expect(client(rawTextFn).c.getQuote(REQ, 'req-raw')).rejects.toMatchObject({ kind: 'bad_response' });

    let i = 0;
    const dateRetryFn = vi.fn(async () => {
      i += 1;
      if (i === 1) return new Response('{}', { status: 503, headers: { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' } });
      return new Response(JSON.stringify(QUOTE), { status: 200 });
    }) as unknown as typeof fetch;
    const { c, sleeps } = client(dateRetryFn);
    expect(await c.getQuote(REQ, 'req-date-ra')).toEqual(QUOTE);
    expect(sleeps).toEqual([200]);
  });

  it('uses default sleep and console logging when not overridden', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      const { fn } = scriptedFetch(503, 200);
      const c = createVendorClient({
        baseUrl: 'http://vendor.test',
        apiKey: 'secret-key',
        timeoutMs: 500,
        maxRetries: 1,
        fetch: fn,
      });
      const p = c.getQuote(REQ, 'req-defaults');
      await vi.advanceTimersByTimeAsync(400);
      expect(await p).toEqual(QUOTE);
      expect(spy).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      spy.mockRestore();
    }
  });

  it('handles non-Error fetch throws, failing body.cancel(), and zero budget', async () => {
    const cancelThrowFn = vi.fn(async () => ({
      ok: false,
      status: 400,
      headers: new Headers(),
      body: {
        cancel: async () => {
          throw new Error('stream already closed');
        },
      },
    })) as unknown as typeof fetch;
    await expect(client(cancelThrowFn).c.getQuote(REQ, 'req-cancel-err')).rejects.toMatchObject({ kind: 'rejected' });

    const strThrowFn = vi.fn(async () => {
      throw 'socket-reset';
    }) as unknown as typeof fetch;
    await expect(client(strThrowFn, { maxRetries: 0 }).c.getQuote(REQ, 'req-str')).rejects.toMatchObject({
      kind: 'unavailable',
    });

    const causeThrowFn = vi.fn(async () => {
      throw new TypeError('fetch failed', { cause: new Error('ECONNREFUSED') });
    }) as unknown as typeof fetch;
    await expect(client(causeThrowFn, { maxRetries: 0 }).c.getQuote(REQ, 'req-cause')).rejects.toThrow(/ECONNREFUSED/);

    const { fn, calls } = scriptedFetch(200);
    await expect(client(fn, { totalBudgetMs: 0 }).c.getQuote(REQ, 'req-zero')).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(calls).toHaveLength(0);
  });

  it('does not count client-aborted requests as vendor failures or wedge half-open probes', async () => {
    let now = 0;
    const breaker = new CircuitBreaker({ failureThreshold: 2, openMs: 10_000, now: () => now });
    const abortFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.signal?.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }
      return new Response(JSON.stringify(QUOTE), { status: 200 });
    }) as unknown as typeof fetch;

    const { c } = client(abortFetch, { circuitBreaker: breaker, maxRetries: 0 });
    // Five client disconnects in a row must leave the breaker closed.
    for (let i = 0; i < 5; i += 1) {
      const ac = new AbortController();
      ac.abort();
      await expect(c.getQuote(REQ, `req-abort-${i}`, { signal: ac.signal })).rejects.toThrow(VendorError);
    }
    expect(breaker.getState()).toBe('closed');
    await expect(c.getQuote(REQ, 'req-ok')).resolves.toEqual(QUOTE);

    // If a half-open probe is aborted by the client, release the probe slot so the next caller can probe.
    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.getState()).toBe('open');
    now += 10_000;
    const probeAbort = new AbortController();
    probeAbort.abort();
    await expect(c.getQuote(REQ, 'req-probe-abort', { signal: probeAbort.signal })).rejects.toThrow(VendorError);
    expect(breaker.getState()).toBe('half-open');
    await expect(c.getQuote(REQ, 'req-probe-recover')).resolves.toEqual(QUOTE);
    expect(breaker.getState()).toBe('closed');
  });
});
