import type { QuoteRequest } from '../shared/quote.js';

export function priceQuote(_req: QuoteRequest) {
  return { commissionRate: 0, totalCommission: 0 };
}
