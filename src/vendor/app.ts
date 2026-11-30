import { randomUUID } from 'node:crypto';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import { QuoteRequest, type QuoteResponse } from '../shared/quote';
import { isValidApiKey } from './auth';
import { priceQuote } from './pricing';

export type VendorOptions = {
  apiKey: string;
  failureRate: number; // share of requests that get a random 500 or 503
  slowRate: number; // share of requests delayed by slowMs, to trip the caller's timeout
  slowMs: number;
  latencyMs: [min: number, max: number];
  rng?: () => number; // injectable so tests are deterministic
  sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createVendorApp(opts: VendorOptions) {
  const rng = opts.rng ?? Math.random;
  const sleep = opts.sleep ?? defaultSleep;
  // shortcut: in-memory and unbounded. A real service would use a shared store with a TTL.
  const replays = new Map<string, QuoteResponse>();

  // Auth runs before body parsing: an unauthenticated caller learns nothing about its payload.
  const requireApiKey: RequestHandler = (req, res, next) => {
    if (isValidApiKey(req.header('api-key'), opts.apiKey)) return next();
    res.status(401).json({ error: 'Missing or invalid api-key' });
  };

  const createQuote: RequestHandler = async (req, res) => {
    const parsed = QuoteRequest.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', issues: parsed.error.issues });
      return;
    }

    const idempotencyKey = req.header('idempotency-key');
    const replay = idempotencyKey ? replays.get(idempotencyKey) : undefined;
    if (replay) {
      res.json(replay);
      return;
    }

    // Simulated network conditions: normal latency, the odd very slow call, random failures.
    const [min, max] = opts.latencyMs;
    await sleep(rng() < opts.slowRate ? opts.slowMs : min + rng() * (max - min));
    if (rng() < opts.failureRate) {
      res.status(rng() < 0.5 ? 500 : 503).json({ error: 'Simulated vendor failure' });
      return;
    }

    const quote: QuoteResponse = { quoteId: randomUUID(), ...priceQuote(parsed.data) };
    if (idempotencyKey) replays.set(idempotencyKey, quote);
    res.json(quote);
  };

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    const status = typeof err?.status === 'number' && err.status < 500 ? err.status : 500;
    res.status(status).json({ error: status === 500 ? 'Internal error' : 'Malformed request' });
  };

  const app = express();
  app.disable('x-powered-by');
  app.post('/v1/commission-quotes', requireApiKey, express.json({ limit: '10kb' }), createQuote);
  app.use(onError);
  return app;
}
