import express from 'express';

export type VendorLogEntry = Record<string, unknown>;

export type VendorOptions = {
  apiKey: string;
  failureRate: number;
  slowRate: number;
  slowMs: number;
  latencyMs: [min: number, max: number];
  maxIdempotencyEntries?: number;
  rng?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (entry: VendorLogEntry) => void;
};

export function createVendorApp(_opts: VendorOptions) {
  const app = express();
  app.get('/healthz', (_req, res) => res.status(501).json({ error: 'NOT_IMPLEMENTED' }));
  app.post('/v1/commission-quotes', (_req, res) => res.status(501).json({ error: 'NOT_IMPLEMENTED' }));
  return app;
}
