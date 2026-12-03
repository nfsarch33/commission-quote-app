export type LogFormat = 'json' | 'emf';

export type RequestTelemetry = {
  requestId: string;
  traceId: string;
  spanId: string;
  method: string;
  route: string;
  status: number;
  durationMs: number;
  vendorAttempts: number;
  vendorDurationMs: number;
  vendorFailed: boolean;
};

export type Telemetry = {
  log: (entry: Record<string, unknown>) => void;
  recordRequest: (summary: RequestTelemetry) => void;
};

const EMF_NAMESPACE = 'CommissionQuoteApp';

export function createTelemetry(
  format: LogFormat = 'json',
  sink: (line: string) => void = (line) => console.log(line),
): Telemetry {
  const emit = (payload: Record<string, unknown>) => sink(JSON.stringify(payload));

  return {
    log: emit,
    recordRequest(summary) {
      emit({
        level: summary.status >= 500 ? 'error' : 'info',
        msg: 'http_request',
        service: 'bff',
        ...summary,
      });

      if (format === 'emf') {
        emit({
          _aws: {
            Timestamp: Date.now(),
            CloudWatchMetrics: [
              {
                Namespace: EMF_NAMESPACE,
                Dimensions: [['Service']],
                Metrics: [
                  { Name: 'RequestCount', Unit: 'Count' },
                  { Name: 'RequestLatency', Unit: 'Milliseconds' },
                  { Name: 'VendorAttempts', Unit: 'Count' },
                  { Name: 'VendorFailures', Unit: 'Count' },
                ],
              },
            ],
          },
          Service: 'bff',
          RequestCount: 1,
          RequestLatency: summary.durationMs,
          VendorAttempts: summary.vendorAttempts,
          VendorFailures: summary.vendorFailed ? 1 : 0,
          RequestId: summary.requestId,
          TraceId: summary.traceId,
        });
      }
    },
  };
}
