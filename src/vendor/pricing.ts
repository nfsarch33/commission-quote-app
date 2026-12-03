import type { QuoteRequest, RiskBand } from '../shared/quote.js';

// Mock pricing. The real vendor owns this formula; these rates are our test data.
// Basis points (1 bp = 0.01%) keep the maths in integers.
const RATE_BPS: Record<RiskBand, number> = { LOW: 50, MEDIUM: 65, HIGH: 80 };

export function priceQuote({ loanAmount, riskBand }: QuoteRequest) {
  const bps = RATE_BPS[riskBand];
  const amountCents = Math.round(loanAmount * 100);
  // Integer maths, rounded half-up to the cent. Floats would drift on values like 0.0065.
  const commissionCents = Math.floor((amountCents * bps + 5_000) / 10_000);
  return { commissionRate: bps / 10_000, totalCommission: commissionCents / 100 };
}
