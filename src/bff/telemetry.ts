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

export function createTelemetry(
  _format: LogFormat = 'json',
  _sink: (line: string) => void = () => undefined,
): Telemetry {
  return {
    log: () => undefined,
    recordRequest: () => undefined,
  };
}
