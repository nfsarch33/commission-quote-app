import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createVendorApp } from '../vendor/app';
import { createBffApp } from './app';
import { loadConfig } from './config';
import { continueTraceparent } from './correlation';
import { startBffServer } from './server';
import { createTelemetry } from './telemetry';
import { createVendorClient, VendorError, type VendorClient } from './vendorClient';

const BODY = { loanAmount: 500_000, loanTermInMonths: 360, riskBand: 'MEDIUM' };
const QUOTE = { quoteId: 'q-1', commissionRate: 0.0065, totalCommission: 3250 };

const bffWith = (getQuote: VendorClient['getQuote']) => {
  const logs: unknown[] = [];
  const app = createBffApp({ vendor: { getQuote: vi.fn(getQuote) }, log: (e) => logs.push(e) });
  return { app, logs };
};

describe('POST /api/quotes', () => {
  it('returns the quote and an x-request-id header', async () => {
    const res = await request(bffWith(async () => QUOTE).app).post('/api/quotes').send(BODY);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(QUOTE);
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('keeps a sane incoming x-request-id and replaces a hostile one', async () => {
    const { app } = bffWith(async () => QUOTE);
    expect((await request(app).post('/api/quotes').set('x-request-id', 'abc-123').send(BODY)).headers['x-request-id']).toBe('abc-123');
    expect((await request(app).post('/api/quotes').set('x-request-id', 'a b<script>').send(BODY)).headers['x-request-id']).not.toContain('<');
  });

  it('rejects invalid input with 400 and field details, without calling the vendor', async () => {
    const getQuote = vi.fn(async () => QUOTE);
    const app = createBffApp({ vendor: { getQuote }, log: () => {} });
    const res = await request(app).post('/api/quotes').send({ loanAmount: -5, loanTermInMonths: 1.5, riskBand: 'low' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.map((d: { field: string }) => d.field)).toEqual(['loanAmount', 'loanTermInMonths', 'riskBand']);
    expect(getQuote).not.toHaveBeenCalled();
  });

  it.each([
    ['timeout', 504, 'UPSTREAM_TIMEOUT'],
    ['unavailable', 503, 'UPSTREAM_UNAVAILABLE'],
    ['circuit_open', 503, 'UPSTREAM_CIRCUIT_OPEN'],
    ['rejected', 502, 'UPSTREAM_ERROR'],
    ['bad_response', 502, 'UPSTREAM_BAD_RESPONSE'],
  ] as const)('maps a vendor "%s" to %i %s', async (kind, status, code) => {
    const { app, logs } = bffWith(async () => {
      throw new VendorError(kind, 'Vendor returned 401', { retryAfterSeconds: 2 });
    });
    const res = await request(app).post('/api/quotes').send(BODY);
    expect(res.status).toBe(status);
    expect(res.body.error).toEqual({ code, message: expect.any(String), requestId: res.headers['x-request-id'] });
    expect(res.body.error.message).not.toContain('401'); // the cause stays in the server log
    if (status === 503) expect(res.headers['retry-after']).toBe('2');
    expect(logs.length).toBeGreaterThanOrEqual(1);
  });

  it('hides unexpected errors behind a 500 with no stack trace', async () => {
    const res = await request(bffWith(async () => { throw new Error('db exploded at line 42'); }).app).post('/api/quotes').send(BODY);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('exploded');
  });

  it('answers malformed JSON with 400 and oversized bodies with 413', async () => {
    const { app } = bffWith(async () => QUOTE);
    const bad = await request(app).post('/api/quotes').set('content-type', 'application/json').send('{"loanAmount":');
    expect([bad.status, bad.body.error.code]).toEqual([400, 'BAD_JSON']);
    const big = await request(app).post('/api/quotes').send({ ...BODY, padding: 'x'.repeat(20_000) });
    expect([big.status, big.body.error.code]).toEqual([413, 'PAYLOAD_TOO_LARGE']);
  });
});

describe('config', () => {
  const env = { VENDOR_API_KEY: 'k'.repeat(16), VENDOR_BASE_URL: 'http://localhost:4000' };
  it('applies defaults', () => {
    expect(loadConfig(env)).toMatchObject({ BFF_PORT: 3000, VENDOR_TIMEOUT_MS: 2000, VENDOR_MAX_RETRIES: 2 });
  });
  it('fails fast without a vendor key', () => {
    expect(() => loadConfig({ ...env, VENDOR_API_KEY: undefined })).toThrow(/VENDOR_API_KEY/);
  });
});

// End to end over real HTTP: BFF -> vendor client -> mock vendor.
describe('BFF + real mock vendor', () => {
  const KEY = 'integration-key-0001';
  let vendorServer: ReturnType<ReturnType<typeof createVendorApp>['listen']>;
  let baseUrl = '';

  beforeAll(async () => {
    const vendorApp = createVendorApp({
      apiKey: KEY,
      failureRate: 0,
      slowRate: 0,
      slowMs: 0,
      latencyMs: [0, 0],
      log: () => {},
    });
    vendorServer = vendorApp.listen(0);
    await new Promise((r) => vendorServer.once('listening', r));
    baseUrl = `http://127.0.0.1:${(vendorServer.address() as AddressInfo).port}`;
  });
  afterAll(() => void vendorServer.close());

  const bff = (apiKey: string) =>
    createBffApp({
      vendor: createVendorClient({ baseUrl, apiKey, timeoutMs: 1000, maxRetries: 0, log: () => {} }),
      log: () => {},
    });

  it('returns a real quote when the key is right', async () => {
    const res = await request(bff(KEY)).post('/api/quotes').send(BODY);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ commissionRate: 0.0065, totalCommission: 3250 });
  });

  it('returns a generic 502 when our configured key is wrong, never echoing a key', async () => {
    const res = await request(bff('wrong-key-wrong-key')).post('/api/quotes').send(BODY);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('UPSTREAM_ERROR');
    expect(JSON.stringify(res.body)).not.toMatch(/wrong-key|integration-key/);
  });
});

describe('BFF hardening (contract v2)', () => {
  it('sets security headers and Cache-Control: no-store on API responses', async () => {
    const { app } = bffWith(async () => QUOTE);
    const res = await request(app).post('/api/quotes').send(BODY);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
  });

  it('continues a valid W3C traceparent and generates one when missing or invalid', async () => {
    const valid = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const continued = continueTraceparent(valid);
    expect(continued.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(continued.spanId).not.toBe('00f067aa0ba902b7');

    const fresh = continueTraceparent('not-a-traceparent');
    expect(fresh.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);

    const { app } = bffWith(async () => QUOTE);
    const res = await request(app).post('/api/quotes').set('traceparent', valid).send(BODY);
    expect(res.headers['traceparent']).toMatch(/^00-4bf92f3577b34da6a3ce929d0e0e4736-[0-9a-f]{16}-01$/);
  });

  it('returns JSON 404 on unknown routes and JSON 405 with Allow on wrong methods', async () => {
    const { app } = bffWith(async () => QUOTE);
    const notFound = await request(app).get('/api/unknown');
    expect(notFound.status).toBe(404);
    expect(notFound.headers['content-type']).toMatch(/application\/json/);
    expect(notFound.body.error.code).toBe('NOT_FOUND');

    const rootNotFound = await request(app).get('/does-not-exist');
    expect(rootNotFound.status).toBe(404);
    expect(rootNotFound.body.error.code).toBe('NOT_FOUND');

    const readyDefault = await request(app).get('/readyz');
    expect(readyDefault.status).toBe(200);
    expect(readyDefault.body).toEqual({ status: 'ready', vendor: 'reachable' });

    const wrongMethod = await request(app).get('/api/quotes');
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers['allow']).toBe('POST');
    expect(wrongMethod.body.error.code).toBe('METHOD_NOT_ALLOWED');
  });

  it('exposes /healthz (always 200) and /readyz (reports vendor reachability and 503 while shutting down)', async () => {
    let shuttingDown = false;
    let vendorUp = true;
    const app = createBffApp({
      vendor: {
        getQuote: async () => QUOTE,
        checkHealth: async () => vendorUp,
      },
      isShuttingDown: () => shuttingDown,
      log: () => {},
    });

    expect((await request(app).get('/healthz')).body).toEqual({ status: 'ok' });
    expect((await request(app).post('/healthz')).status).toBe(405);

    const r1 = await request(app).get('/readyz');
    expect(r1.status).toBe(200);
    expect(r1.body).toEqual({ status: 'ready', vendor: 'reachable' });

    // Vendor outage does NOT fail readiness (prevents cascading restarts)
    vendorUp = false;
    const r2 = await request(app).get('/readyz');
    expect(r2.status).toBe(200);
    expect(r2.body).toEqual({ status: 'ready', vendor: 'unreachable' });

    // Shutting down DOES fail readiness with 503
    shuttingDown = true;
    const r3 = await request(app).get('/readyz');
    expect(r3.status).toBe(503);
    expect(r3.body).toEqual({ status: 'shutting_down' });
    expect((await request(app).post('/readyz')).status).toBe(405);
  });

  it('emits structured JSON access logs and CloudWatch EMF envelopes when LOG_FORMAT=emf', async () => {
    const lines: string[] = [];
    const telemetry = createTelemetry('emf', (line) => lines.push(line));
    const app = createBffApp({
      vendor: {
        getQuote: async (_req, _id, opts) => {
          opts?.onTelemetry?.({ attempts: 2, durationMs: 42, failed: false });
          return QUOTE;
        },
      },
      telemetry,
    });

    const res = await request(app).post('/api/quotes').send(BODY);
    expect(res.status).toBe(200);
    const parsed = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(parsed.some((p) => p.msg === 'http_request' && p.status === 200 && p.vendorAttempts === 2)).toBe(true);
    const emf = parsed.find((p) => '_aws' in p);
    expect(emf).toBeDefined();
    expect(emf?.RequestCount).toBe(1);
    expect(emf?.VendorAttempts).toBe(2);
    expect(emf?.VendorFailures).toBe(0);
  });

  it('enforces https VENDOR_BASE_URL in production unless ALLOW_INSECURE_VENDOR_URL=true', () => {
    const base = { NODE_ENV: 'production', VENDOR_API_KEY: 'k'.repeat(16), VENDOR_BASE_URL: 'http://vendor:4000' };
    expect(() => loadConfig(base)).toThrow(/VENDOR_BASE_URL/);
    expect(loadConfig({ ...base, ALLOW_INSECURE_VENDOR_URL: 'true' }).ALLOW_INSECURE_VENDOR_URL).toBe(true);
    expect(loadConfig({ ...base, ALLOW_INSECURE_VENDOR_URL: '1' }).ALLOW_INSECURE_VENDOR_URL).toBe(true);
    expect(
      loadConfig({
        ...base,
        VENDOR_BASE_URL: 'https://vendor.example.com',
        ALLOW_INSECURE_VENDOR_URL: 'false',
        BFF_PORT: '',
      }).ALLOW_INSECURE_VENDOR_URL,
    ).toBe(false);
    expect(() => loadConfig({ ...base, ALLOW_INSECURE_VENDOR_URL: 'maybe' })).toThrow(/ALLOW_INSECURE_VENDOR_URL/);
    expect(loadConfig({ ...base, VENDOR_BASE_URL: 'https://vendor.example.com' }).VENDOR_BASE_URL).toBe(
      'https://vendor.example.com',
    );
    expect(() => loadConfig({ ...base, VENDOR_BASE_URL: 'https://vendor.example.com', BFF_PORT: '70000' })).toThrow(/BFF_PORT/);
    expect(() => loadConfig({ ...base, VENDOR_BASE_URL: 'https://vendor.example.com', BFF_PORT: 'abc' })).toThrow(/BFF_PORT/);
  });

  it('serves built SPA assets and index.html with no-store when webDistDir is configured', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cqa-web-'));
    try {
      writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root"></div>');
      writeFileSync(join(dir, 'app.js'), 'console.log("ok");');
      const app = createBffApp({ vendor: { getQuote: async () => QUOTE }, webDistDir: dir, log: () => {} });

      const html = await request(app).get('/');
      expect(html.status).toBe(200);
      expect(html.headers['cache-control']).toBe('no-store');
      expect(html.text).toContain('id="root"');

      const asset = await request(app).get('/app.js');
      expect(asset.status).toBe(200);
      expect(asset.text).toContain('console.log');

      // Unknown /api/* still returns JSON 404, never index.html
      const api404 = await request(app).get('/api/missing');
      expect(api404.status).toBe(404);
      expect(api404.body.error.code).toBe('NOT_FOUND');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('starts and gracefully stops the BFF server on an ephemeral port and handles SIGTERM', async () => {
    const lines: string[] = [];
    const signals = new EventEmitter();
    const exits: number[] = [];
    const handle = await startBffServer(
      {
        VENDOR_API_KEY: 'k'.repeat(16),
        VENDOR_BASE_URL: 'http://127.0.0.1:9',
        BFF_PORT: '0',
      },
      { sink: (line) => lines.push(line), signals, exit: (code) => exits.push(code) },
    );
    const res = await fetch(`http://127.0.0.1:${handle.port}/readyz`);
    expect(res.status).toBe(200);

    signals.emit('SIGTERM');
    await handle.close();
    await handle.close(); // idempotent
    await new Promise((r) => setTimeout(r, 10));
    expect(exits).toEqual([0]);
    expect(lines.some((l) => l.includes('bff_started'))).toBe(true);
    expect(lines.some((l) => l.includes('bff_shutdown_signal'))).toBe(true);
    expect(lines.some((l) => l.includes('bff_stopped'))).toBe(true);
  });

  it('aborts the vendor call when the HTTP client disconnects mid-flight', async () => {
    let seenSignal: AbortSignal | undefined;
    let markStarted!: () => void;
    const started = new Promise<void>((r) => {
      markStarted = r;
    });
    const app = createBffApp({
      vendor: {
        getQuote: async (_req, _id, opts) => {
          seenSignal = opts?.signal;
          markStarted();
          return new Promise((_, reject) => {
            opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          });
        },
      },
      log: () => {},
    });
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as AddressInfo).port;
    try {
      const ac = new AbortController();
      const reqPromise = fetch(`http://127.0.0.1:${port}/api/quotes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(BODY),
        signal: ac.signal,
      }).catch(() => {});
      await started;
      ac.abort();
      await reqPromise;
      await new Promise((r) => setTimeout(r, 25));
      expect(seenSignal?.aborted).toBe(true);
    } finally {
      server.close();
    }
  });

  it('uses default console sink, logs non-Error throws and records EMF failure metrics', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const appDefault = createBffApp({
        vendor: {
          getQuote: async () => {
            throw 'raw-string-error';
          },
        },
        webDistDir: '/nonexistent-dir-cqa',
      });
      const errRes = await request(appDefault).post('/api/quotes').send(BODY);
      expect(errRes.status).toBe(500);
      expect(spy).toHaveBeenCalled();

      const lines: string[] = [];
      const emfApp = createBffApp({
        vendor: {
          getQuote: async (_req, _id, opts) => {
            opts?.onTelemetry?.({ attempts: 3, durationMs: 99, failed: true });
            throw new VendorError('timeout', 'timed out');
          },
        },
        telemetry: createTelemetry('emf', (l) => lines.push(l)),
      });
      const failRes = await request(emfApp).post('/api/quotes').send(BODY);
      expect(failRes.status).toBe(504);
      const emf = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((p) => '_aws' in p);
      expect(emf?.VendorFailures).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});
