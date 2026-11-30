import { randomUUID } from 'node:crypto';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import type { ApiErrorBody } from '../shared/errors';
import { QuoteRequest, toFieldErrors } from '../shared/quote';
import { toApiError } from './errors';
import type { VendorClient } from './vendorClient';

type Deps = { vendor: VendorClient; log?: (entry: Record<string, unknown>) => void };

export function createBffApp({ vendor, log = (e) => console.error(JSON.stringify(e)) }: Deps) {
  // Reuse a caller's request id if it looks sane, so one id follows the request through every log.
  const requestId: RequestHandler = (req, res, next) => {
    const incoming = req.header('x-request-id');
    res.locals.requestId = incoming && /^[\w-]{1,64}$/.test(incoming) ? incoming : randomUUID();
    res.setHeader('x-request-id', res.locals.requestId);
    next();
  };

  const createQuote: RequestHandler = async (req, res) => {
    const parsed = QuoteRequest.safeParse(req.body);
    if (!parsed.success) {
      const body: ApiErrorBody = {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Some loan details are invalid.',
          requestId: res.locals.requestId,
          details: toFieldErrors(parsed.error),
        },
      };
      res.status(400).json(body);
      return;
    }
    res.json(await vendor.getQuote(parsed.data, res.locals.requestId));
  };

  // Express 5 sends rejected async handlers here. Log the detail, return only the safe summary.
  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    const { status, code, message } = toApiError(err);
    log({ requestId: res.locals.requestId, status, code, detail: err instanceof Error ? err.message : String(err) });
    const body: ApiErrorBody = { error: { code, message, requestId: res.locals.requestId } };
    res.status(status).json(body);
  };

  const app = express();
  app.disable('x-powered-by');
  app.use(requestId);
  app.post('/api/quotes', express.json({ limit: '10kb' }), createQuote);
  app.use(onError);
  return app;
}
