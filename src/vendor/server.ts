import type { Server } from 'node:http';
import type { VendorLogEntry } from './app.js';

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
  _env: NodeJS.ProcessEnv = process.env,
  _opts: StartVendorOptions = {},
): Promise<RunningVendorServer> {
  throw new Error('Vendor server stub not yet implemented');
}
