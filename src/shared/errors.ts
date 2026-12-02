import type { FieldError } from './quote.js';

// Every non-2xx response from our BFF has this shape.
export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'BAD_JSON'
  | 'PAYLOAD_TOO_LARGE'
  | 'NOT_FOUND'
  | 'METHOD_NOT_ALLOWED'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_UNAVAILABLE'
  | 'UPSTREAM_CIRCUIT_OPEN'
  | 'UPSTREAM_ERROR'
  | 'UPSTREAM_BAD_RESPONSE'
  | 'INTERNAL_ERROR';

export type ApiErrorBody = {
  error: { code: ErrorCode; message: string; requestId?: string; details?: FieldError[] };
};
