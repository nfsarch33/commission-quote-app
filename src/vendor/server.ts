import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createVendorApp, type VendorLogEntry } from './app.js';
import { loadVendorConfig } from './config.js';

export type RunningVendorServer = {
  server: Server;
  port: number;
  close: () => Promise<void>;
};

export type SignalSource = {
  once: (event: 'SIGTERM' | 'SIGINT', listener: () => void) => unknown;
};

export type StartVendorOptions = {
  log?: (entry: VendorLogEntry) => void;
  registerSignals?: boolean;
  signals?: SignalSource;
  exit?: (code: number) => void;
};

export async function startVendorServer(
  env: NodeJS.ProcessEnv = process.env,
  opts: StartVendorOptions = {},
): Promise<RunningVendorServer> {
  const config = loadVendorConfig(env);
  const log = opts.log ?? ((entry: VendorLogEntry) => console.log(JSON.stringify(entry)));
  const app = createVendorApp({
    apiKey: config.VENDOR_API_KEY,
    failureRate: config.FAILURE_RATE,
    slowRate: config.SLOW_RATE,
    slowMs: 3_000,
    latencyMs: [100, 600],
    maxIdempotencyEntries: config.IDEMPOTENCY_MAX_ENTRIES,
    log,
  });

  const server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(config.VENDOR_PORT, () => resolve(s));
    s.on('error', reject);
  });

  const addr = server.address() as AddressInfo;
  const port = addr.port;
  log({ level: 'info', msg: 'vendor_started', port });

  let closing: Promise<void> | undefined;
  const close = () => {
    if (closing) return closing;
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
          log({ level: 'info', msg: 'vendor_stopped', port });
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
      log({ level: 'info', msg: 'vendor_shutdown_signal', signal });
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
  startVendorServer().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
/* v8 ignore stop */
