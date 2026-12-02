import { randomBytes, randomUUID } from 'node:crypto';

const REQUEST_ID_RE = /^[\w-]{1,64}$/;
const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ALL_ZERO_TRACE = '0'.repeat(32);
const ALL_ZERO_SPAN = '0'.repeat(16);

export type TraceContext = {
  traceparent: string;
  traceId: string;
  spanId: string;
};

export function resolveRequestId(incoming: string | undefined): string {
  return incoming && REQUEST_ID_RE.test(incoming) ? incoming : randomUUID();
}

// Continue a valid W3C traceparent with a fresh span id, or start a new trace when absent/malformed.
export function continueTraceparent(incoming: string | undefined): TraceContext {
  const spanId = randomBytes(8).toString('hex');
  const match = incoming ? TRACEPARENT_RE.exec(incoming.trim()) : null;
  if (match && match[1] && match[2] && match[3] && match[1] !== ALL_ZERO_TRACE && match[2] !== ALL_ZERO_SPAN) {
    const traceId = match[1];
    const flags = match[3];
    return {
      traceId,
      spanId,
      traceparent: `00-${traceId}-${spanId}-${flags}`,
    };
  }
  const traceId = randomBytes(16).toString('hex');
  return {
    traceId,
    spanId,
    traceparent: `00-${traceId}-${spanId}-01`,
  };
}
