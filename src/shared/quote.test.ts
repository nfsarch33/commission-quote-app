import { describe, expect, it } from 'vitest';
import { QuoteRequest, toFieldErrors } from './quote';

const valid = { loanAmount: 500_000, loanTermInMonths: 360, riskBand: 'MEDIUM' };
const badFields = (input: unknown) => {
  const r = QuoteRequest.safeParse(input);
  return r.success ? [] : [...new Set(toFieldErrors(r.error).map((e) => e.field))];
};

describe('QuoteRequest', () => {
  it('accepts a valid request and the exact boundaries', () => {
    expect(QuoteRequest.safeParse(valid).success).toBe(true);
    for (const loanAmount of [1_000, 10_000_000, 1234.56]) {
      expect(QuoteRequest.safeParse({ ...valid, loanAmount }).success).toBe(true);
    }
    for (const loanTermInMonths of [1, 360]) {
      expect(QuoteRequest.safeParse({ ...valid, loanTermInMonths }).success).toBe(true);
    }
  });

  it.each([undefined, '500000', 0, -1, 999.99, 10_000_000.01, NaN, Infinity, 1000.005])(
    'rejects loanAmount %s',
    (loanAmount) => expect(badFields({ ...valid, loanAmount })).toEqual(['loanAmount']),
  );

  it.each([undefined, 0, 1.5, 361, -12])('rejects loanTermInMonths %s', (loanTermInMonths) =>
    expect(badFields({ ...valid, loanTermInMonths })).toEqual(['loanTermInMonths']),
  );

  it.each([undefined, 'low', 'EXTREME', 1])('rejects riskBand %s', (riskBand) =>
    expect(badFields({ ...valid, riskBand })).toEqual(['riskBand']),
  );

  it('reports every bad field at once with readable messages', () => {
    const r = QuoteRequest.safeParse({});
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(toFieldErrors(r.error)).toEqual([
        { field: 'loanAmount', message: 'Enter a loan amount' },
        { field: 'loanTermInMonths', message: 'Enter a loan term' },
        { field: 'riskBand', message: 'Choose a risk band: LOW, MEDIUM or HIGH' },
      ]);
    }
  });

  it('uses "body" when the top-level payload is not an object', () => {
    const r = QuoteRequest.safeParse([]);
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(toFieldErrors(r.error)[0]?.field).toBe('body');
    }
  });
});
