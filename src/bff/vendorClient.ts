import { randomUUID } from 'node:crypto';
import { QuoteResponse, type QuoteRequest } from '../shared/quote';

export type VendorFailure = 'timeout' | 'unavailable' | 'rejected' | 'bad_response';

export class VendorError extends Error {
  constructor(
    readonly kind: VendorFailure,
    message: string,
  ) {
    super(message);
  }
}

export type VendorClient = { getQuote(req: QuoteRequest, requestId: string): Promise<QuoteResponse> };

type Options = {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  maxRetries: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  rng?: () => number;
  log?: (entry: Record<string, unknown>) => void;
};

// Transient statuses worth another try. 4xx means our request or key is wrong: retrying won't help.
const RETRYABLE = new Set([500, 502, 503, 504]);

export function createVendorClient(opts: Options): VendorClient {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const rng = opts.rng ?? Math.random;
  const log = opts.log ?? ((entry) => console.log(JSON.stringify(entry)));
  // String join, not new URL('/v1/...', base): that would drop a path prefix such as /sandbox.
  const url = `${opts.baseUrl.replace(/\/$/, '')}/v1/commission-quotes`;

  return {
    async getQuote(req, requestId) {
      // One key for every attempt: if a "failed" attempt actually reached the vendor,
      // the retry gets the same quote back instead of creating a second one.
      const idempotencyKey = randomUUID();
      let failure: VendorError = new VendorError('unavailable', 'No attempt made');

      for (let attempt = 1; attempt <= opts.maxRetries + 1; attempt++) {
        if (attempt > 1) await sleep(200 * 2 ** (attempt - 2) + rng() * 100); // 200ms, 400ms... plus jitter

        let res: Response;
        try {
          res = await doFetch(url, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'api-key': opts.apiKey,
              'idempotency-key': idempotencyKey,
              'x-request-id': requestId,
            },
            body: JSON.stringify(req),
            signal: AbortSignal.timeout(opts.timeoutMs),
          });
        } catch (err) {
          const timedOut = err instanceof Error && err.name === 'TimeoutError';
          failure = timedOut
            ? new VendorError('timeout', `No response within ${opts.timeoutMs}ms`)
            : new VendorError('unavailable', `Network error: ${err instanceof Error ? err.message : err}`);
          log({ requestId, attempt, outcome: failure.kind });
          continue;
        }

        if (res.ok) return parseQuote(res);
        if (!RETRYABLE.has(res.status)) {
          throw new VendorError('rejected', `Vendor returned ${res.status}`);
        }
        failure = new VendorError('unavailable', `Vendor returned ${res.status}`);
        log({ requestId, attempt, outcome: failure.kind, status: res.status });
      }
      throw failure;
    },
  };
}

// Trust nothing from outside: a 200 with the wrong shape is still a failure.
async function parseQuote(res: Response): Promise<QuoteResponse> {
  const body = await res.json().catch(() => undefined);
  const parsed = QuoteResponse.safeParse(body);
  if (!parsed.success) throw new VendorError('bad_response', 'Vendor response did not match the contract');
  return parsed.data;
}
