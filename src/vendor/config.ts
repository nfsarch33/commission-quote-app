export type VendorConfig = {
  VENDOR_API_KEY: string;
  VENDOR_PORT: number;
  FAILURE_RATE: number;
  SLOW_RATE: number;
  IDEMPOTENCY_MAX_ENTRIES: number;
  LOG_LEVEL: 'debug' | 'info' | 'warn' | 'error';
  SHUTDOWN_TIMEOUT_MS: number;
};

export function loadVendorConfig(_env: NodeJS.ProcessEnv): VendorConfig {
  return {
    VENDOR_API_KEY: 'stub-vendor-key',
    VENDOR_PORT: 4000,
    FAILURE_RATE: 0,
    SLOW_RATE: 0,
    IDEMPOTENCY_MAX_ENTRIES: 10_000,
    LOG_LEVEL: 'info',
    SHUTDOWN_TIMEOUT_MS: 10_000,
  };
}
