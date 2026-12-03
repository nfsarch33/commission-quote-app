import express from 'express';
import type { Telemetry } from './telemetry.js';
import type { VendorClient } from './vendorClient.js';

export type BffDeps = {
  vendor: VendorClient;
  log?: (entry: Record<string, unknown>) => void;
  telemetry?: Telemetry;
  webDistDir?: string;
  isShuttingDown?: () => boolean;
};

export function createBffApp(_deps: BffDeps) {
  const app = express();
  app.get('/healthz', (_req, res) => res.status(501).json({ error: 'NOT_IMPLEMENTED' }));
  app.get('/readyz', (_req, res) => res.status(501).json({ error: 'NOT_IMPLEMENTED' }));
  app.post('/api/quotes', (_req, res) => res.status(501).json({ error: 'NOT_IMPLEMENTED' }));
  return app;
}
