import { EventEmitter } from 'node:events';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { QuoteResponse } from '../shared/quote';
import { createVendorApp, type VendorOptions } from './app';
import { isValidApiKey } from './auth';
import { loadVendorConfig } from './config';
import { priceQuote } from './pricing';
import { startVendorServer } from './server';

const KEY = 'test-key-123';
const body = { loanAmount: 500_000, loanTermInMonths: 360, riskBand: 'MEDIUM' };

// A calm vendor by default: no failures, no delay. Tests opt into chaos.
const vendor = (overrides: Partial<VendorOptions> = {}) =>
  createVendorApp({
    apiKey: KEY,
    failureRate: 0,
    slowRate: 0,
    slowMs: 0,
    latencyMs: [0, 0],
    sleep: async () => {},
    log: () => {},
    ...overrides,
  });

const post = (app: ReturnType<typeof vendor>, headers: Record<string, string> = { 'api-key': KEY }) =>
  request(app).post('/v1/commission-quotes').set(headers).send(body);

describe('vendor auth', () => {
  it('rejects a missing api-key with 401', async () => {
    const res = await post(vendor(), {});
    expect(res.status).toBe(401);
    expect(res.body).not.toHaveProperty('quoteId');
  });

  it('rejects a wrong key, including one of the same length', async () => {
    expect((await post(vendor(), { 'api-key': 'nope' })).status).toBe(401);
    expect((await post(vendor(), { 'api-key': 'test-key-124' })).status).toBe(401);
  });

  it('checks auth before the body, so bad bodies from strangers still get 401', async () => {
    const res = await request(vendor()).post('/v1/commission-quotes').send({ junk: true });
    expect(res.status).toBe(401);
  });

  it('isValidApiKey handles empty and different-length input without throwing', () => {
    expect(isValidApiKey(undefined, KEY)).toBe(false);
    expect(isValidApiKey('', KEY)).toBe(false);
    expect(isValidApiKey('x'.repeat(500), KEY)).toBe(false);
    expect(isValidApiKey(KEY, KEY)).toBe(true);
  });
});

describe('vendor contract', () => {
  it('returns a quote matching the agreed response shape', async () => {
    const res = await post(vendor());
    expect(res.status).toBe(200);
    expect(QuoteResponse.parse(res.body)).toEqual({
      quoteId: expect.any(String),
      commissionRate: 0.0065,
      totalCommission: 3250,
    });
  });

  it('rejects an invalid body with 400', async () => {
    const res = await request(vendor())
      .post('/v1/commission-quotes')
      .set('api-key', KEY)
      .send({ ...body, riskBand: 'EXTREME' });
    expect(res.status).toBe(400);
  });

  it('rejects malformed JSON with 400, not 500', async () => {
    const res = await request(vendor())
      .post('/v1/commission-quotes')
      .set({ 'api-key': KEY, 'content-type': 'application/json' })
      .send('{"loanAmount":');
    expect(res.status).toBe(400);
  });

  it('replays the same quote for a repeated Idempotency-Key', async () => {
    const app = vendor();
    const headers = { 'api-key': KEY, 'idempotency-key': 'abc' };
    const first = await post(app, headers);
    const second = await post(app, headers);
    const other = await post(app, { 'api-key': KEY, 'idempotency-key': 'xyz' });
    expect(second.body.quoteId).toBe(first.body.quoteId);
    expect(other.body.quoteId).not.toBe(first.body.quoteId);
  });
});

describe('vendor chaos', () => {
  it('fails with 500 or 503 deterministically when the dice say so', async () => {
    const res500 = await post(vendor({ failureRate: 1, rng: () => 0.1 }));
    expect(res500.status).toBe(500);
    expect(res500.headers['retry-after']).toBeUndefined();

    const rolls503 = [0.9, 0.5, 0.1, 0.9];
    let i = 0;
    const res503 = await post(vendor({ failureRate: 1, rng: () => rolls503[i++] ?? 0.9 }));
    expect(res503.status).toBe(503);
    expect(res503.headers['retry-after']).toBe('1');
  });

  it('waits slowMs on a slow roll', async () => {
    const waits: number[] = [];
    await post(vendor({ slowRate: 1, slowMs: 3_000, sleep: async (ms) => void waits.push(ms) }));
    expect(waits).toEqual([3_000]);
  });
});

describe('pricing', () => {
  it.each([
    ['LOW', 100_000, 0.005, 500],
    ['MEDIUM', 100_000, 0.0065, 650],
    ['HIGH', 100_000, 0.008, 800],
  ] as const)('%s band', (riskBand, loanAmount, rate, total) => {
    expect(priceQuote({ loanAmount, loanTermInMonths: 12, riskBand })).toEqual({
      commissionRate: rate,
      totalCommission: total,
    });
  });

  it('rounds half-up to the cent with no float drift', () => {
    // 333,333.33 x 0.65% = 2166.666645 -> 2166.67
    expect(priceQuote({ loanAmount: 333_333.33, loanTermInMonths: 12, riskBand: 'MEDIUM' }).totalCommission).toBe(2166.67);
    // 1,030 x 0.65% = 6.695 exactly -> 6.70. Naive Math.round(1030 * 0.0065 * 100) / 100 gives 6.69.
    expect(priceQuote({ loanAmount: 1_030, loanTermInMonths: 12, riskBand: 'MEDIUM' }).totalCommission).toBe(6.7);
  });
});

describe('vendor hardening (contract v2)', () => {
  it('returns WWW-Authenticate header and structured UNAUTHORIZED body on 401', async () => {
    const res = await post(vendor(), {});
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain('ApiKey');
    expect(res.body).toEqual({
      error: { code: 'UNAUTHORIZED', message: 'Missing or invalid api-key' },
    });
  });

  it('protects GET /healthz with api-key and rejects other methods with 405', async () => {
    const app = vendor();
    expect((await request(app).get('/healthz')).status).toBe(401);
    const ok = await request(app).get('/healthz').set('api-key', KEY);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ status: 'ok' });

    const wrongMethod = await request(app).delete('/healthz').set('api-key', KEY);
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers['allow']).toBe('GET');
  });

  it('returns JSON 404 on unknown routes and JSON 405 with Allow on wrong method', async () => {
    const app = vendor();
    const notFound = await request(app).get('/does-not-exist');
    expect(notFound.status).toBe(404);
    expect(notFound.headers['content-type']).toMatch(/application\/json/);
    expect(notFound.body.error.code).toBe('NOT_FOUND');

    const methodNotAllowed = await request(app).get('/v1/commission-quotes').set('api-key', KEY);
    expect(methodNotAllowed.status).toBe(405);
    expect(methodNotAllowed.headers['allow']).toBe('POST');
    expect(methodNotAllowed.body.error.code).toBe('METHOD_NOT_ALLOWED');
  });

  it('maps oversized body to 413 PAYLOAD_TOO_LARGE and non-JSON to 415', async () => {
    const app = vendor();
    const big = await request(app)
      .post('/v1/commission-quotes')
      .set({ 'api-key': KEY, 'content-type': 'application/json' })
      .send(JSON.stringify({ padding: 'x'.repeat(12_000) }));
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe('PAYLOAD_TOO_LARGE');

    const badType = await request(app)
      .post('/v1/commission-quotes')
      .set({ 'api-key': KEY, 'content-type': 'text/plain' })
      .send('hello');
    expect(badType.status).toBe(415);
    expect(badType.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('returns 409 when an overlapping request reuses an in-flight Idempotency-Key', async () => {
    let releaseFirst!: () => void;
    let markEntered!: () => void;
    const firstBlocked = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const firstEntered = new Promise<void>((r) => {
      markEntered = r;
    });
    let calls = 0;
    const app = vendor({
      sleep: async () => {
        calls += 1;
        if (calls === 1) {
          markEntered();
          await firstBlocked;
        }
      },
    });

    // Attach .then() so supertest dispatches the request immediately.
    const p1 = post(app, { 'api-key': KEY, 'idempotency-key': 'inflight-1' }).then((r) => r);
    await firstEntered;

    const p2 = await post(app, { 'api-key': KEY, 'idempotency-key': 'inflight-1' });
    expect(p2.status).toBe(409);
    expect(p2.body.error.code).toBe('IDEMPOTENCY_KEY_IN_PROGRESS');

    // Different payload while in flight -> 422
    const p2Diff = await request(app)
      .post('/v1/commission-quotes')
      .set({ 'api-key': KEY, 'idempotency-key': 'inflight-1' })
      .send({ ...body, loanAmount: 999_000 });
    expect(p2Diff.status).toBe(422);
    expect(p2Diff.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    releaseFirst();
    const r1 = await p1;
    expect(r1.status).toBe(200);
    // Subsequent replay returns the exact same quoteId
    const r3 = await post(app, { 'api-key': KEY, 'idempotency-key': 'inflight-1' });
    expect(r3.status).toBe(200);
    expect(r3.body.quoteId).toBe(r1.body.quoteId);
  });

  it('returns 422 when reusing an Idempotency-Key with a different payload', async () => {
    const app = vendor();
    const first = await post(app, { 'api-key': KEY, 'idempotency-key': 'reuse-1' });
    expect(first.status).toBe(200);

    const changed = await request(app)
      .post('/v1/commission-quotes')
      .set({ 'api-key': KEY, 'idempotency-key': 'reuse-1' })
      .send({ ...body, loanAmount: 600_000 });
    expect(changed.status).toBe(422);
    expect(changed.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('bounds the idempotency store to maxIdempotencyEntries', async () => {
    const app = vendor({ maxIdempotencyEntries: 2 });
    const k1 = await post(app, { 'api-key': KEY, 'idempotency-key': 'k1' });
    await post(app, { 'api-key': KEY, 'idempotency-key': 'k2' });
    await post(app, { 'api-key': KEY, 'idempotency-key': 'k3' }); // evicts k1
    const k1Again = await post(app, { 'api-key': KEY, 'idempotency-key': 'k1' });
    expect(k1Again.body.quoteId).not.toBe(k1.body.quoteId);
  });

  it('does not cache failed attempts and sends Retry-After: 1 on 503', async () => {
    // 1st req: slow check (0.9 >= 0), normal latency rng (0.5), fail check (0.0 < 0.5), 500-vs-503 (0.9 >= 0.5 -> 503)
    // 2nd req: slow check (0.9), normal latency rng (0.5), fail check (0.9 >= 0.5 -> succeed)
    const rolls = [0.9, 0.5, 0.0, 0.9, 0.9, 0.5, 0.9];
    let i = 0;
    const app = vendor({
      failureRate: 0.5,
      rng: () => rolls[i++] ?? 0.9,
    });
    const first = await post(app, { 'api-key': KEY, 'idempotency-key': 'retry-ok' });
    expect(first.status).toBe(503);
    expect(first.headers['retry-after']).toBe('1');

    const second = await post(app, { 'api-key': KEY, 'idempotency-key': 'retry-ok' });
    expect(second.status).toBe(200);
  });

  it('logs structured request summaries without ever logging the api-key', async () => {
    const logs: Record<string, unknown>[] = [];
    const app = vendor({ log: (entry) => logs.push(entry) });
    await post(app, { 'api-key': KEY, 'x-request-id': 'req-42' });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ msg: 'http_request', status: 200, requestId: 'req-42' });
    expect(JSON.stringify(logs)).not.toContain(KEY);
  });

  it('validates vendor config and fails fast on bad port or rates', () => {
    const ok = loadVendorConfig({ VENDOR_API_KEY: 'valid-vendor-key' });
    expect(ok.VENDOR_PORT).toBe(4000);
    expect(ok.FAILURE_RATE).toBe(0.2);
    expect(ok.IDEMPOTENCY_MAX_ENTRIES).toBe(10_000);

    expect(() => loadVendorConfig({})).toThrow(/VENDOR_API_KEY/);
    expect(() => loadVendorConfig({ VENDOR_API_KEY: 'valid-vendor-key', VENDOR_PORT: 'not-a-port' })).toThrow(/VENDOR_PORT/);
    expect(() => loadVendorConfig({ VENDOR_API_KEY: 'valid-vendor-key', VENDOR_PORT: '70000' })).toThrow(/VENDOR_PORT/);
    expect(() => loadVendorConfig({ VENDOR_API_KEY: 'valid-vendor-key', FAILURE_RATE: '1.5' })).toThrow(/FAILURE_RATE/);
  });

  it('starts and gracefully stops the vendor server on an ephemeral port', async () => {
    const logs: Record<string, unknown>[] = [];
    const signals = new EventEmitter();
    const exits: number[] = [];
    const handle = await startVendorServer(
      { VENDOR_API_KEY: 'valid-vendor-key', VENDOR_PORT: '0', FAILURE_RATE: '', SLOW_RATE: '0' },
      { log: (e) => logs.push(e), signals, exit: (code) => exits.push(code) },
    );
    const res = await fetch(`http://127.0.0.1:${handle.port}/healthz`, {
      headers: { 'api-key': 'valid-vendor-key' },
    });
    expect(res.status).toBe(200);

    signals.emit('SIGTERM');
    await handle.close();
    await handle.close(); // idempotent second close
    await new Promise((r) => setTimeout(r, 10));
    expect(exits).toEqual([0]);
    expect(logs.some((l) => l.msg === 'vendor_started')).toBe(true);
    expect(logs.some((l) => l.msg === 'vendor_shutdown_signal')).toBe(true);
    expect(logs.some((l) => l.msg === 'vendor_stopped')).toBe(true);
  });

  it('handles unsupported charset (415), unexpected internal errors (500), and default logging', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const appDefault = createVendorApp({
        apiKey: KEY,
        failureRate: 0,
        slowRate: 0,
        slowMs: 0,
        latencyMs: [0, 0],
        sleep: async () => {},
      });
      const utf16 = await request(appDefault)
        .post('/v1/commission-quotes')
        .set({ 'api-key': KEY, 'content-type': 'application/json; charset=iso-8859-1' })
        .send(JSON.stringify(body));
      expect(utf16.status).toBe(415);
      expect(utf16.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
      expect(spy).toHaveBeenCalled();

      const broken = vendor({
        sleep: async () => {
          throw 'unexpected-string';
        },
      });
      const boom = await post(broken);
      expect(boom.status).toBe(500);
      expect(boom.body.error.code).toBe('INTERNAL_ERROR');

      const realSleepApp = createVendorApp({
        apiKey: KEY,
        failureRate: 0,
        slowRate: 0,
        slowMs: 0,
        latencyMs: [0, 1],
        log: () => {},
      });
      const ok = await post(realSleepApp);
      expect(ok.status).toBe(200);
    } finally {
      spy.mockRestore();
    }
  });
});
