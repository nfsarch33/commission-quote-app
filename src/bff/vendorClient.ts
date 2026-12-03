import type { QuoteRequest, QuoteResponse } from '../shared/quote.js';
import type { CircuitBreaker } from './circuitBreaker.js';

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

export function createVendorClient(_opts: VendorClientOptions): Required<VendorClient> {
  return {
    async getQuote() {
      throw new VendorError('unavailable', 'Vendor client stub not yet implemented');
    },
    async checkHealth() {
      return false;
    },
  };
}
