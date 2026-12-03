import type { ErrorCode } from '../shared/errors.js';
import { VendorError, type VendorFailure } from './vendorClient.js';

export type MappedError = {
  status: number;
  code: ErrorCode;
  message: string;
  retryAfterSeconds?: number;
};

// What the browser sees for each vendor failure. Deliberately vague about the cause:
// a 401 from the vendor means OUR key is wrong, which is an ops problem, not the user's.
const VENDOR_FAILURES: Record<VendorFailure, MappedError> = {
  timeout: {
    status: 504,
    code: 'UPSTREAM_TIMEOUT',
    message: 'The quote service took too long to respond. Please try again.',
  },
  unavailable: {
    status: 503,
    code: 'UPSTREAM_UNAVAILABLE',
    message: 'The quote service is temporarily unavailable. Please try again.',
    retryAfterSeconds: 1,
  },
  circuit_open: {
    status: 503,
    code: 'UPSTREAM_CIRCUIT_OPEN',
    message: 'The quote service is temporarily unavailable. Please try again shortly.',
    retryAfterSeconds: 10,
  },
  rejected: {
    status: 502,
    code: 'UPSTREAM_ERROR',
    message: 'We could not get a quote right now.',
  },
  bad_response: {
    status: 502,
    code: 'UPSTREAM_BAD_RESPONSE',
    message: 'We could not get a quote right now.',
  },
};

export function toApiError(err: unknown): MappedError {
  if (err instanceof VendorError) {
    const base = VENDOR_FAILURES[err.kind];
    return err.retryAfterSeconds !== undefined ? { ...base, retryAfterSeconds: err.retryAfterSeconds } : base;
  }
  // Errors raised by express.json() carry a `type`.
  const type = (err as { type?: string } | null)?.type;
  if (type === 'entity.parse.failed') return { status: 400, code: 'BAD_JSON', message: 'Request body is not valid JSON.' };
  if (type === 'entity.too.large') return { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' };
  return { status: 500, code: 'INTERNAL_ERROR', message: 'Something went wrong.' };
}
