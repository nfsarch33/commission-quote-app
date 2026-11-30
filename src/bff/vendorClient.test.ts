import { describe, expect, it, vi } from 'vitest';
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
});
