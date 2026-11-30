import type { ErrorCode } from '../shared/errors';
import { VendorError, type VendorFailure } from './vendorClient';

type Mapped = { status: number; code: ErrorCode; message: string };

// What the browser sees for each vendor failure. Deliberately vague about the cause:
// a 401 from the vendor means OUR key is wrong, which is an ops problem, not the user's.
const VENDOR_FAILURES: Record<VendorFailure, Mapped> = {
  timeout: { status: 504, code: 'UPSTREAM_TIMEOUT', message: 'The quote service took too long to respond. Please try again.' },
  unavailable: { status: 502, code: 'UPSTREAM_UNAVAILABLE', message: 'The quote service is temporarily unavailable. Please try again.' },
  rejected: { status: 502, code: 'UPSTREAM_ERROR', message: 'We could not get a quote right now.' },
  bad_response: { status: 502, code: 'UPSTREAM_BAD_RESPONSE', message: 'We could not get a quote right now.' },
};

export function toApiError(err: unknown): Mapped {
  if (err instanceof VendorError) return VENDOR_FAILURES[err.kind];
  // Errors raised by express.json() carry a `type`.
  const type = (err as { type?: string } | null)?.type;
  if (type === 'entity.parse.failed') return { status: 400, code: 'BAD_JSON', message: 'Request body is not valid JSON.' };
  if (type === 'entity.too.large') return { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' };
  return { status: 500, code: 'INTERNAL_ERROR', message: 'Something went wrong.' };
}
