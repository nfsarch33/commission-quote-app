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

const DEFAULT_TIMEOUT_MS = 15_000;

function isTimeoutError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null || !('name' in err)) return false;
  const name = (err as { name: unknown }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}

// Calls our own BFF (same origin). The browser never sees the vendor or its key.
export async function requestQuote(input: QuoteRequest, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<QuoteResponse> {
  let res: Response;
  try {
    res = await fetch('/api/quotes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (isTimeoutError(err)) {
      throw new QuoteError('The request timed out. Please try again.');
    }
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
