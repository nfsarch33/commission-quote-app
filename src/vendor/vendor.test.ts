import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { QuoteResponse } from '../shared/quote';
import { createVendorApp, type VendorOptions } from './app';
import { isValidApiKey } from './auth';
import { priceQuote } from './pricing';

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
  it('fails with a 5xx when the dice say so', async () => {
    const res = await post(vendor({ failureRate: 1 }));
    expect([500, 503]).toContain(res.status);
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
