import { z } from 'zod';

// The agreed vendor contract. The limits are our assumptions, not the vendor's (see README).
export const LIMITS = {
  minAmount: 1_000,
  maxAmount: 10_000_000,
  minTerm: 1,
  maxTerm: 360,
} as const;

export const RISK_BANDS = ['LOW', 'MEDIUM', 'HIGH'] as const;
export type RiskBand = (typeof RISK_BANDS)[number];

const hasAtMostTwoDecimals = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

export const QuoteRequest = z.object({
  loanAmount: z
    .number({
      error: (iss) => (iss.input === undefined ? 'Enter a loan amount' : 'Loan amount must be a number'),
    })
    .finite('Loan amount must be a number')
    .min(LIMITS.minAmount, `Loan amount must be at least $${LIMITS.minAmount.toLocaleString('en-AU')}`)
    .max(LIMITS.maxAmount, `Loan amount must be at most $${LIMITS.maxAmount.toLocaleString('en-AU')}`)
    .refine(hasAtMostTwoDecimals, 'Loan amount can have at most 2 decimal places'),
  loanTermInMonths: z
    .number({
      error: (iss) => (iss.input === undefined ? 'Enter a loan term' : 'Loan term must be a number'),
    })
    .int('Loan term must be a whole number of months')
    .min(LIMITS.minTerm, `Loan term must be at least ${LIMITS.minTerm} month`)
    .max(LIMITS.maxTerm, `Loan term must be at most ${LIMITS.maxTerm} months`),
  riskBand: z.enum(RISK_BANDS, {
    error: 'Choose a risk band: LOW, MEDIUM or HIGH',
  }),
});
export type QuoteRequest = z.infer<typeof QuoteRequest>;

export const QuoteResponse = z.object({
  quoteId: z.string().min(1),
  commissionRate: z.number().finite().nonnegative(),
  totalCommission: z.number().finite().nonnegative(),
});
export type QuoteResponse = z.infer<typeof QuoteResponse>;

export type FieldError = { field: string; message: string };

export function toFieldErrors(error: z.ZodError): FieldError[] {
  return error.issues.map((i) => ({ field: i.path.join('.') || 'body', message: i.message }));
}
