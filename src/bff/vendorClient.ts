import { randomUUID } from 'node:crypto';
import { QuoteResponse, type QuoteRequest } from '../shared/quote.js';
import { CircuitBreaker } from './circuitBreaker.js';

export type VendorFailure = 'timeout' | 'unavailable' | 'circuit_open' | 'rejected' | 'bad_response';

export type VendorErrorMeta = {
  retryAfterSeconds?: number;
  attempts?: number;
  durationMs?: number;
};

export class VendorError extends Error {
  readonly retryAfterSeconds?: number;
  readonly attempts?: number;
  readonly durationMs?: number;

  constructor(
    readonly kind: VendorFailure,
    message: string,
    meta: VendorErrorMeta = {},
  ) {
    super(message);
    this.retryAfterSeconds = meta.retryAfterSeconds;
    this.attempts = meta.attempts;
    this.durationMs = meta.durationMs;
  }
}

export type VendorTelemetry = {
  attempts: number;
  durationMs: number;
  failed: boolean;
};

export type QuoteCallOptions = {
  traceparent?: string;
  signal?: AbortSignal;
  onTelemetry?: (telemetry: VendorTelemetry) => void;
};

export type VendorClient = {
  getQuote(req: QuoteRequest, requestId: string, opts?: QuoteCallOptions): Promise<QuoteResponse>;
  checkHealth?: (signal?: AbortSignal) => Promise<boolean>;
};

export type VendorClientOptions = {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  maxRetries: number;
  totalBudgetMs?: number;
  circuitBreaker?: CircuitBreaker;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  rng?: () => number;
  now?: () => number;
  log?: (entry: Record<string, unknown>) => void;
};

// Transient statuses worth another try. 409 = overlapping same-key in progress; 429 = rate-limited.
const RETRYABLE = new Set([408, 409, 429, 500, 502, 503, 504]);
const MAX_RETRY_AFTER_MS = 2_000;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const defaultLog = (entry: Record<string, unknown>) => console.log(JSON.stringify(entry));

async function cancelBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // Best-effort connection cleanup; ignore stream teardown errors.
  }
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  return Math.min(Number(trimmed) * 1000, MAX_RETRY_AFTER_MS);
}

function isTimeoutError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null || !('name' in err)) return false;
  const name = (err as { name: unknown }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}

export function createVendorClient(opts: VendorClientOptions): Required<VendorClient> {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const rng = opts.rng ?? Math.random;
  const now = opts.now ?? Date.now;
  const log = opts.log ?? defaultLog;
  const totalBudgetMs = opts.totalBudgetMs ?? 8_000;
  const breaker = opts.circuitBreaker ?? new CircuitBreaker();

  // String join, not new URL('/v1/...', base): that would drop a path prefix such as /sandbox.
  const base = opts.baseUrl.replace(/\/$/, '');
  const quoteUrl = `${base}/v1/commission-quotes`;
  const healthUrl = `${base}/healthz`;

  return {
    async getQuote(req, requestId, callOpts = {}) {
      const startedAt = now();
      const decision = breaker.allowRequest();
      if (!decision.allowed) {
        const durationMs = now() - startedAt;
        callOpts.onTelemetry?.({ attempts: 0, durationMs, failed: true });
        throw new VendorError('circuit_open', 'Vendor circuit breaker is open', {
          retryAfterSeconds: decision.retryAfterSeconds,
          attempts: 0,
          durationMs,
        });
      }

      // One key for every attempt: if a "failed" attempt actually reached the vendor,
      // the retry gets the same quote back instead of creating a second one.
      const idempotencyKey = randomUUID();
      const deadline = startedAt + totalBudgetMs;
      let attemptsMade = 0;
      let nextDelayMs: number | undefined;
      let failure: VendorError = new VendorError('unavailable', 'No attempt made', { retryAfterSeconds: 1 });

      for (let attempt = 1; attempt <= opts.maxRetries + 1; attempt++) {
        if (attempt > 1) {
          const delayMs = nextDelayMs ?? 200 * 2 ** (attempt - 2) + rng() * 100;
          const remaining = deadline - now();
          if (remaining <= delayMs || callOpts.signal?.aborted) break;
          await sleep(delayMs);
          nextDelayMs = undefined;
        }

        const remaining = deadline - now();
        if (remaining <= 0 || callOpts.signal?.aborted) break;

        attemptsMade = attempt;
        const attemptTimeoutMs = Math.min(opts.timeoutMs, remaining);
        const timeoutSignal = AbortSignal.timeout(attemptTimeoutMs);
        const signal = callOpts.signal ? AbortSignal.any([timeoutSignal, callOpts.signal]) : timeoutSignal;

        const headers: Record<string, string> = {
          'content-type': 'application/json',
          'api-key': opts.apiKey,
          'idempotency-key': idempotencyKey,
          'x-request-id': requestId,
        };
        if (callOpts.traceparent) headers['traceparent'] = callOpts.traceparent;

        let res: Response;
        let rawBody: string | undefined;
        try {
          res = await doFetch(quoteUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(req),
            redirect: 'error',
            signal,
          });
          if (res.ok) {
            // Read the body inside the same try/catch so a stalled stream classifies as timeout/unavailable.
            rawBody = await res.text();
          }
        } catch (err) {
          const timedOut = isTimeoutError(err) && !callOpts.signal?.aborted;
          const cause =
            err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : '';
          failure = timedOut
            ? new VendorError('timeout', `No response within ${attemptTimeoutMs}ms`)
            : new VendorError(
                'unavailable',
                `Network error: ${err instanceof Error ? err.message : String(err)}${cause}`,
                {
                  retryAfterSeconds: 1,
                },
              );
          log({ level: 'warn', msg: 'vendor_attempt_failed', requestId, attempt, outcome: failure.kind });
          if (callOpts.signal?.aborted) break;
          continue;
        }

        if (res.ok) {
          try {
            const quote = parseQuoteText(rawBody ?? '');
            breaker.recordSuccess();
            callOpts.onTelemetry?.({ attempts: attemptsMade, durationMs: now() - startedAt, failed: false });
            return quote;
          } catch (err) {
            breaker.releaseProbe();
            callOpts.onTelemetry?.({ attempts: attemptsMade, durationMs: now() - startedAt, failed: true });
            throw err;
          }
        }

        // Always drain/cancel non-2xx bodies so undici sockets are returned to the pool.
        await cancelBody(res);

        if (!RETRYABLE.has(res.status)) {
          breaker.releaseProbe();
          const durationMs = now() - startedAt;
          callOpts.onTelemetry?.({ attempts: attemptsMade, durationMs, failed: true });
          throw new VendorError('rejected', `Vendor returned ${res.status}`, { attempts: attemptsMade, durationMs });
        }

        const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
        if (retryAfterMs !== undefined) nextDelayMs = retryAfterMs;
        failure = new VendorError('unavailable', `Vendor returned ${res.status}`, {
          retryAfterSeconds: Math.max(1, Math.ceil((retryAfterMs ?? 1000) / 1000)),
        });
        log({ level: 'warn', msg: 'vendor_attempt_failed', requestId, attempt, outcome: failure.kind, status: res.status });
      }

      const durationMs = now() - startedAt;
      if (callOpts.signal?.aborted) {
        breaker.releaseProbe();
      } else {
        breaker.recordFailure();
      }
      callOpts.onTelemetry?.({ attempts: attemptsMade, durationMs, failed: true });
      throw new VendorError(failure.kind, failure.message, {
        retryAfterSeconds: failure.retryAfterSeconds,
        attempts: attemptsMade,
        durationMs,
      });
    },

    async checkHealth(signal?: AbortSignal): Promise<boolean> {
      const timeoutSignal = AbortSignal.timeout(Math.min(opts.timeoutMs, 1_500));
      const combined = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;
      try {
        const res = await doFetch(healthUrl, {
          method: 'GET',
          headers: { 'api-key': opts.apiKey },
          redirect: 'error',
          signal: combined,
        });
        await cancelBody(res);
        return res.ok;
      } catch {
        return false;
      }
    },
  };
}

// Trust nothing from outside: a 200 with invalid JSON or wrong shape is still a failure.
function parseQuoteText(raw: string): QuoteResponse {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new VendorError('bad_response', 'Vendor response did not match the contract');
  }
  const parsed = QuoteResponse.safeParse(body);
  if (!parsed.success) throw new VendorError('bad_response', 'Vendor response did not match the contract');
  return parsed.data;
}
