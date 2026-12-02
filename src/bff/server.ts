import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createBffApp } from './app.js';
import { CircuitBreaker } from './circuitBreaker.js';
import { loadConfig } from './config.js';
import { createTelemetry } from './telemetry.js';
import { createVendorClient } from './vendorClient.js';

export type RunningBffServer = {
  server: Server;
  port: number;
  close: () => Promise<void>;
};

export type SignalSource = {
  once: (event: 'SIGTERM' | 'SIGINT', listener: () => void) => unknown;
};

export type StartBffOptions = {
  sink?: (line: string) => void;
  registerSignals?: boolean;
  signals?: SignalSource;
  exit?: (code: number) => void;
};

export async function startBffServer(
  env: NodeJS.ProcessEnv = process.env,
  opts: StartBffOptions = {},
): Promise<RunningBffServer> {
  const config = loadConfig(env);
  const telemetry = createTelemetry(config.LOG_FORMAT, opts.sink);
  const circuitBreaker = new CircuitBreaker({
    failureThreshold: config.BREAKER_FAILURE_THRESHOLD,
    openMs: config.BREAKER_OPEN_MS,
  });
  const vendor = createVendorClient({
    baseUrl: config.VENDOR_BASE_URL,
    apiKey: config.VENDOR_API_KEY,
    timeoutMs: config.VENDOR_TIMEOUT_MS,
    maxRetries: config.VENDOR_MAX_RETRIES,
    totalBudgetMs: config.VENDOR_TOTAL_BUDGET_MS,
    circuitBreaker,
    log: telemetry.log,
  });

  let shuttingDown = false;
  const app = createBffApp({
    vendor,
    telemetry,
    webDistDir: config.WEB_DIST_DIR,
    isShuttingDown: () => shuttingDown,
  });

  const server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(config.BFF_PORT, () => resolve(s));
    s.on('error', reject);
  });

  const addr = server.address() as AddressInfo;
  const port = addr.port;
  telemetry.log({ level: 'info', msg: 'bff_started', port, logFormat: config.LOG_FORMAT });

  let closing: Promise<void> | undefined;
  const close = () => {
    if (closing) return closing;
    shuttingDown = true;
    closing = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        server.closeAllConnections?.();
        resolve();
      }, config.SHUTDOWN_TIMEOUT_MS);
      timer.unref();
      server.close((err) => {
        clearTimeout(timer);
        if (err) reject(err);
        else {
          telemetry.log({ level: 'info', msg: 'bff_stopped', port });
          resolve();
        }
      });
    });
    return closing;
  };

  if (opts.registerSignals !== false) {
    const target = opts.signals ?? process;
    const exit = opts.exit ?? ((code: number) => process.exit(code));
    const onSignal = (signal: string) => {
      telemetry.log({ level: 'info', msg: 'bff_shutdown_signal', signal });
      void close().then(() => exit(0));
    };
    for (const sig of ['SIGTERM', 'SIGINT'] as const) {
      target.once(sig, () => onSignal(sig));
    }
  }

  return { server, port, close };
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

/* v8 ignore start */
if (isEntrypoint) {
  startBffServer().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err), '\nCopy .env.example to .env first.');
    process.exit(1);
  });
}
/* v8 ignore stop */
