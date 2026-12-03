import type { FieldError, QuoteRequest, QuoteResponse } from '../shared/quote';

export class QuoteError extends Error {
  constructor(
    message: string,
    readonly requestId?: string,
    readonly details: FieldError[] = [],
  ) {
    super(message);
  }
}

export async function requestQuote(_input: QuoteRequest, _timeoutMs = 15_000): Promise<QuoteResponse> {
  throw new QuoteError('Quote API stub not yet implemented');
}
