import type { Server } from 'node:http';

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
  _env: NodeJS.ProcessEnv = process.env,
  _opts: StartBffOptions = {},
): Promise<RunningBffServer> {
  throw new Error('BFF server stub not yet implemented');
}
