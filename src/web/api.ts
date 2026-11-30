import type { ApiErrorBody } from '../shared/errors';
import { QuoteResponse, type FieldError, type QuoteRequest } from '../shared/quote';

export class QuoteError extends Error {
  constructor(
    message: string,
    readonly requestId?: string,
    readonly details: FieldError[] = [],
  ) {
    super(message);
  }
}

// Calls our own BFF (same origin). The browser never sees the vendor or its key.
export async function requestQuote(input: QuoteRequest): Promise<QuoteResponse> {
  let res: Response;
  try {
    res = await fetch('/api/quotes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
  } catch {
    throw new QuoteError('Could not reach the server. Check your connection and try again.');
  }

  const body: unknown = await res.json().catch(() => undefined);
  if (res.ok) {
    const quote = QuoteResponse.safeParse(body);
    if (quote.success) return quote.data;
  }
  const error = (body as ApiErrorBody | undefined)?.error;
  throw new QuoteError(
    error?.message ?? 'Something went wrong. Please try again.',
    error?.requestId ?? res.headers.get('x-request-id') ?? undefined,
    error?.details,
  );
}
