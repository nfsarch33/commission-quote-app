export type TraceContext = {
  traceparent: string;
  traceId: string;
  spanId: string;
};

export function resolveRequestId(_incoming: string | undefined): string {
  return 'stub-request-id';
}

export function continueTraceparent(_incoming: string | undefined): TraceContext {
  return {
    traceId: '0'.repeat(32),
    spanId: '0'.repeat(16),
    traceparent: '00-' + '0'.repeat(32) + '-' + '0'.repeat(16) + '-00',
  };
}
