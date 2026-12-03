import { defineConfig } from '@playwright/test';

const VENDOR_PORT = 4410;
const BFF_PORT = 3410;
const E2E_API_KEY = 'e2e-test-vendor-key-00000001';

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: `http://127.0.0.1:${BFF_PORT}`,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
  ],
  webServer: [
    {
      command: 'node dist/vendor/server.js',
      port: VENDOR_PORT,
      reuseExistingServer: false,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...process.env,
        VENDOR_PORT: String(VENDOR_PORT),
        VENDOR_API_KEY: E2E_API_KEY,
        FAILURE_RATE: '0',
        SLOW_RATE: '0',
      },
    },
    {
      command: 'node dist/bff/server.js',
      url: `http://127.0.0.1:${BFF_PORT}/healthz`,
      reuseExistingServer: false,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        BFF_PORT: String(BFF_PORT),
        VENDOR_BASE_URL: `http://127.0.0.1:${VENDOR_PORT}`,
        ALLOW_INSECURE_VENDOR_URL: 'true',
        VENDOR_API_KEY: E2E_API_KEY,
        WEB_DIST_DIR: './dist/web',
      },
    },
  ],
});
