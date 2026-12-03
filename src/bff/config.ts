export type Config = {
  NODE_ENV: 'development' | 'test' | 'production';
  VENDOR_API_KEY: string;
  VENDOR_BASE_URL: string;
  ALLOW_INSECURE_VENDOR_URL: boolean;
  BFF_PORT: number;
  VENDOR_TIMEOUT_MS: number;
  VENDOR_MAX_RETRIES: number;
  VENDOR_TOTAL_BUDGET_MS: number;
  BREAKER_FAILURE_THRESHOLD: number;
  BREAKER_OPEN_MS: number;
  WEB_DIST_DIR?: string;
  LOG_LEVEL: 'debug' | 'info' | 'warn' | 'error';
  LOG_FORMAT: 'json' | 'emf';
  SHUTDOWN_TIMEOUT_MS: number;
};

export function loadConfig(_env: NodeJS.ProcessEnv): Config {
  return {
    NODE_ENV: 'test',
    VENDOR_API_KEY: 'stub-vendor-api-key-0000',
    VENDOR_BASE_URL: 'http://127.0.0.1:4000',
    ALLOW_INSECURE_VENDOR_URL: true,
    BFF_PORT: 3000,
    VENDOR_TIMEOUT_MS: 2000,
    VENDOR_MAX_RETRIES: 2,
    VENDOR_TOTAL_BUDGET_MS: 8000,
    BREAKER_FAILURE_THRESHOLD: 5,
    BREAKER_OPEN_MS: 10_000,
    LOG_LEVEL: 'info',
    LOG_FORMAT: 'json',
    SHUTDOWN_TIMEOUT_MS: 10_000,
  };
}
