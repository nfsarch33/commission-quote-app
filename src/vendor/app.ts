import { randomUUID } from 'node:crypto';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import { QuoteRequest, type QuoteResponse } from '../shared/quote.js';
import { isValidApiKey } from './auth.js';
import { priceQuote } from './pricing.js';

export type VendorLogEntry = Record<string, unknown>;

export type VendorOptions = {
  apiKey: string;
  failureRate: number; // share of requests that get a random 500 or 503
  slowRate: number; // share of requests delayed by slowMs, to trip the caller's timeout
  slowMs: number;
  latencyMs: [min: number, max: number];
  maxIdempotencyEntries?: number;
  rng?: () => number; // injectable so tests are deterministic
  sleep?: (ms: number) => Promise<void>;
  log?: (entry: VendorLogEntry) => void;
};

type ReplayEntry = {
  fingerprint: string;
  quote: QuoteResponse;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const defaultLog = (entry: VendorLogEntry) => console.log(JSON.stringify(entry));

const payloadFingerprint = (req: QuoteRequest) =>
  JSON.stringify([req.loanAmount, req.loanTermInMonths, req.riskBand]);

export function createVendorApp(opts: VendorOptions) {
  const rng = opts.rng ?? Math.random;
  const sleep = opts.sleep ?? defaultSleep;
  const log = opts.log ?? defaultLog;
  const maxEntries = opts.maxIdempotencyEntries ?? 10_000;

  // Bounded LRU map for completed quotes + in-flight map to reject overlapping retries cleanly.
  const replays = new Map<string, ReplayEntry>();
  const inFlight = new Map<string, string>();

  const recordReplay = (key: string, entry: ReplayEntry) => {
    if (replays.has(key)) replays.delete(key);
    while (replays.size >= maxEntries) {
      const oldest = replays.keys().next().value;
      if (oldest === undefined) break;
      replays.delete(oldest);
    }
    replays.set(key, entry);
  };

  // Auth runs before body parsing: an unauthenticated caller learns nothing about its payload.
  const requireApiKey: RequestHandler = (req, res, next) => {
    if (isValidApiKey(req.header('api-key'), opts.apiKey)) return next();
    res.setHeader('WWW-Authenticate', 'ApiKey realm="commission-quotes"');
    res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Missing or invalid api-key' },
    });
  };

  const requireJsonContentType: RequestHandler = (req, res, next) => {
    const contentType = req.header('content-type') ?? '';
    if (!contentType || /^application\/json(\s*;|$)/i.test(contentType)) {
      return next();
    }
    res.status(415).json({
      error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json' },
    });
  };

  const createQuote: RequestHandler = async (req, res) => {
    const parsed = QuoteRequest.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: { code: 'INVALID_REQUEST', message: 'Invalid request', issues: parsed.error.issues },
      });
      return;
    }

    const idempotencyKey = req.header('idempotency-key')?.trim() || undefined;
    const fingerprint = payloadFingerprint(parsed.data);

    if (idempotencyKey) {
      const activeFingerprint = inFlight.get(idempotencyKey);
      if (activeFingerprint !== undefined) {
        if (activeFingerprint !== fingerprint) {
          res.status(422).json({
            error: {
              code: 'IDEMPOTENCY_KEY_REUSED',
              message: 'Idempotency-Key was already used with a different request payload',
            },
          });
          return;
        }
        res.status(409).json({
          error: {
            code: 'IDEMPOTENCY_KEY_IN_PROGRESS',
            message: 'A request with this Idempotency-Key is already in progress',
          },
        });
        return;
      }

      const replay = replays.get(idempotencyKey);
      if (replay) {
        if (replay.fingerprint !== fingerprint) {
          res.status(422).json({
            error: {
              code: 'IDEMPOTENCY_KEY_REUSED',
              message: 'Idempotency-Key was already used with a different request payload',
            },
          });
          return;
        }
        // Touch for LRU order
        replays.delete(idempotencyKey);
        replays.set(idempotencyKey, replay);
        res.json(replay.quote);
        return;
      }

      inFlight.set(idempotencyKey, fingerprint);
    }

    try {
      // Simulated network conditions: normal latency, the odd very slow call, random failures.
      const [min, max] = opts.latencyMs;
      await sleep(rng() < opts.slowRate ? opts.slowMs : min + rng() * (max - min));
      if (rng() < opts.failureRate) {
        const failStatus = rng() < 0.5 ? 500 : 503;
        if (failStatus === 503) res.setHeader('Retry-After', '1');
        res.status(failStatus).json({
          error: { code: 'SIMULATED_FAILURE', message: 'Simulated vendor failure' },
        });
        return;
      }

      const quote: QuoteResponse = { quoteId: randomUUID(), ...priceQuote(parsed.data) };
      if (idempotencyKey) recordReplay(idempotencyKey, { fingerprint, quote });
      res.json(quote);
    } finally {
      if (idempotencyKey) inFlight.delete(idempotencyKey);
    }
  };

  const onError: ErrorRequestHandler = (err, req, res, _next) => {
    const type = typeof err?.type === 'string' ? err.type : '';
    const status = typeof err?.status === 'number' ? err.status : 500;

    if (type === 'entity.too.large' || status === 413) {
      res.status(413).json({
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds 10kb limit' },
      });
      return;
    }
    if (type === 'charset.unsupported' || type === 'encoding.unsupported' || status === 415) {
      res.status(415).json({
        error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Unsupported media type or charset' },
      });
      return;
    }
    if (status >= 400 && status < 500) {
      res.status(400).json({
        error: { code: 'MALFORMED_JSON', message: 'Request body is not valid JSON' },
      });
      return;
    }

    log({
      level: 'error',
      msg: 'vendor_internal_error',
      requestId: req.header('x-request-id'),
      detail: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Internal error' } });
  };

  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    const startedAt = Date.now();
    res.on('finish', () => {
      log({
        level: res.statusCode >= 500 ? 'error' : 'info',
        msg: 'http_request',
        service: 'vendor',
        requestId: req.header('x-request-id') ?? null,
        traceparent: req.header('traceparent') ?? null,
        method: req.method,
        route: req.path,
        status: res.statusCode,
        durationMs: Date.now() - startedAt,
      });
    });
    next();
  });

  app
    .route('/healthz')
    .get(requireApiKey, (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ status: 'ok' });
    })
    .all((_req, res) => {
      res.setHeader('Allow', 'GET');
      res.status(405).json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' } });
    });

  app
    .route('/v1/commission-quotes')
    .post(requireApiKey, requireJsonContentType, express.json({ limit: '10kb' }), createQuote)
    .all((_req, res) => {
      res.setHeader('Allow', 'POST');
      res.status(405).json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' } });
    });

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found' } });
  });

  app.use(onError);
  return app;
}
