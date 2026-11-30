import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createVendorApp } from '../vendor/app';
import { createBffApp } from './app';
import { loadConfig } from './config';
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
    ['unavailable', 502, 'UPSTREAM_UNAVAILABLE'],
    ['rejected', 502, 'UPSTREAM_ERROR'],
    ['bad_response', 502, 'UPSTREAM_BAD_RESPONSE'],
  ] as const)('maps a vendor "%s" to %i %s', async (kind, status, code) => {
    const { app, logs } = bffWith(async () => {
      throw new VendorError(kind, 'Vendor returned 401');
    });
    const res = await request(app).post('/api/quotes').send(BODY);
    expect(res.status).toBe(status);
    expect(res.body.error).toEqual({ code, message: expect.any(String), requestId: res.headers['x-request-id'] });
    expect(res.body.error.message).not.toContain('401'); // the cause stays in the server log
    expect(logs).toHaveLength(1);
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
    const vendorApp = createVendorApp({ apiKey: KEY, failureRate: 0, slowRate: 0, slowMs: 0, latencyMs: [0, 0] });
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
