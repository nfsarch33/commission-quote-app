import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import type { ApiErrorBody } from '../shared/errors.js';
import { QuoteRequest, toFieldErrors } from '../shared/quote.js';
import { continueTraceparent, resolveRequestId } from './correlation.js';
import { toApiError } from './errors.js';
import { createTelemetry, type Telemetry } from './telemetry.js';
import type { VendorClient } from './vendorClient.js';

export type BffDeps = {
  vendor: VendorClient;
  log?: (entry: Record<string, unknown>) => void;
  telemetry?: Telemetry;
  webDistDir?: string;
  isShuttingDown?: () => boolean;
};

type BffLocals = {
  requestId: string;
  traceId: string;
  spanId: string;
  traceparent: string;
  vendorAttempts: number;
  vendorDurationMs: number;
  vendorFailed: boolean;
};

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export function createBffApp(deps: BffDeps) {
  const telemetry: Telemetry =
    deps.telemetry ??
    (deps.log
      ? {
          log: deps.log,
          recordRequest: (summary) => deps.log!({ level: summary.status >= 500 ? 'error' : 'info', msg: 'http_request', service: 'bff', ...summary }),
        }
      : createTelemetry('json'));
  const isShuttingDown = deps.isShuttingDown ?? (() => false);

  const securityHeaders: RequestHandler = (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', CSP_HEADER);
    next();
  };

  const noStore: RequestHandler = (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };

  // Correlate every request with x-request-id and W3C traceparent, and emit one summary log on finish.
  const correlationAndLogging: RequestHandler = (req, res, next) => {
    const startedAt = Date.now();
    const requestId = resolveRequestId(req.header('x-request-id'));
    const trace = continueTraceparent(req.header('traceparent'));
    const locals: BffLocals = {
      requestId,
      traceId: trace.traceId,
      spanId: trace.spanId,
      traceparent: trace.traceparent,
      vendorAttempts: 0,
      vendorDurationMs: 0,
      vendorFailed: false,
    };
    Object.assign(res.locals, locals);
    res.setHeader('x-request-id', requestId);
    res.setHeader('traceparent', trace.traceparent);

    res.on('finish', () => {
      const state = res.locals as BffLocals;
      telemetry.recordRequest({
        requestId: state.requestId,
        traceId: state.traceId,
        spanId: state.spanId,
        method: req.method,
        route: req.path,
        status: res.statusCode,
        durationMs: Date.now() - startedAt,
        vendorAttempts: state.vendorAttempts,
        vendorDurationMs: state.vendorDurationMs,
        vendorFailed: state.vendorFailed,
      });
    });

    next();
  };

  const createQuote: RequestHandler = async (req, res) => {
    const locals = res.locals as BffLocals;
    const parsed = QuoteRequest.safeParse(req.body);
    if (!parsed.success) {
      const body: ApiErrorBody = {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Some loan details are invalid.',
          requestId: locals.requestId,
          details: toFieldErrors(parsed.error),
        },
      };
      res.status(400).json(body);
      return;
    }

    const abortController = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) abortController.abort();
    };
    res.once('close', onClose);
    try {
      const quote = await deps.vendor.getQuote(parsed.data, locals.requestId, {
        traceparent: locals.traceparent,
        signal: abortController.signal,
        onTelemetry: (t) => {
          locals.vendorAttempts = t.attempts;
          locals.vendorDurationMs = t.durationMs;
          locals.vendorFailed = t.failed;
        },
      });
      res.json(quote);
    } finally {
      res.off('close', onClose);
    }
  };

  // Express 5 sends rejected async handlers here. Log the detail, return only the safe summary.
  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    const locals = res.locals as BffLocals;
    const mapped = toApiError(err);
    telemetry.log({
      level: mapped.status >= 500 ? 'error' : 'warn',
      msg: 'bff_request_error',
      requestId: locals.requestId,
      traceId: locals.traceId,
      status: mapped.status,
      code: mapped.code,
      detail: err instanceof Error ? err.message : String(err),
    });
    res.setHeader('Cache-Control', 'no-store');
    if (mapped.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', String(mapped.retryAfterSeconds));
    }
    const body: ApiErrorBody = {
      error: { code: mapped.code, message: mapped.message, requestId: locals.requestId },
    };
    res.status(mapped.status).json(body);
  };

  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(correlationAndLogging);

  app
    .route('/healthz')
    .get(noStore, (_req, res) => {
      res.json({ status: 'ok' });
    })
    .all(noStore, (_req, res) => {
      const locals = res.locals as BffLocals;
      res.setHeader('Allow', 'GET');
      const body: ApiErrorBody = {
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.', requestId: locals.requestId },
      };
      res.status(405).json(body);
    });

  app
    .route('/readyz')
    .get(noStore, async (_req, res) => {
      if (isShuttingDown()) {
        res.status(503).json({ status: 'shutting_down' });
        return;
      }
      const vendorReachable = deps.vendor.checkHealth ? await deps.vendor.checkHealth() : true;
      res.json({
        status: 'ready',
        vendor: vendorReachable ? 'reachable' : 'unreachable',
      });
    })
    .all(noStore, (_req, res) => {
      const locals = res.locals as BffLocals;
      res.setHeader('Allow', 'GET');
      const body: ApiErrorBody = {
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.', requestId: locals.requestId },
      };
      res.status(405).json(body);
    });

  app
    .route('/api/quotes')
    .post(noStore, express.json({ limit: '10kb' }), createQuote)
    .all(noStore, (_req, res) => {
      const locals = res.locals as BffLocals;
      res.setHeader('Allow', 'POST');
      const body: ApiErrorBody = {
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.', requestId: locals.requestId },
      };
      res.status(405).json(body);
    });

  // Unknown API routes always get JSON 404, even when static SPA serving is enabled.
  app.use('/api', noStore, (_req, res) => {
    const locals = res.locals as BffLocals;
    const body: ApiErrorBody = {
      error: { code: 'NOT_FOUND', message: 'Not found.', requestId: locals.requestId },
    };
    res.status(404).json(body);
  });

  if (deps.webDistDir) {
    const distRoot = resolve(deps.webDistDir);
    const indexPath = join(distRoot, 'index.html');
    if (existsSync(indexPath)) {
      const indexHtml = readFileSync(indexPath, 'utf8');
      app.use(express.static(distRoot, { index: false }));
      app.get('{*splat}', noStore, (_req, res) => {
        res.type('html').send(indexHtml);
      });
    }
  }

  app.use(noStore, (_req, res) => {
    const locals = res.locals as BffLocals;
    const body: ApiErrorBody = {
      error: { code: 'NOT_FOUND', message: 'Not found.', requestId: locals.requestId },
    };
    res.status(404).json(body);
  });

  app.use(onError);
  return app;
}
