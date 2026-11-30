import { createBffApp } from './app';
import { loadConfig, type Config } from './config';
import { createVendorClient } from './vendorClient';

let config: Config;
try {
  config = loadConfig(process.env);
} catch (err) {
  console.error((err as Error).message, '\nCopy .env.example to .env first.');
  process.exit(1);
}

const vendor = createVendorClient({
  baseUrl: config.VENDOR_BASE_URL,
  apiKey: config.VENDOR_API_KEY,
  timeoutMs: config.VENDOR_TIMEOUT_MS,
  maxRetries: config.VENDOR_MAX_RETRIES,
});

createBffApp({ vendor }).listen(config.BFF_PORT, () =>
  console.log(`BFF listening on http://localhost:${config.BFF_PORT}`),
);
