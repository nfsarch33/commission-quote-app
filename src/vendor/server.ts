import { createVendorApp } from './app';

const apiKey = process.env.VENDOR_API_KEY;
if (!apiKey) {
  console.error('VENDOR_API_KEY is not set. Copy .env.example to .env first.');
  process.exit(1);
}

const port = Number(process.env.VENDOR_PORT ?? 4000);
const app = createVendorApp({
  apiKey,
  failureRate: Number(process.env.FAILURE_RATE ?? 0.2),
  slowRate: Number(process.env.SLOW_RATE ?? 0.05),
  slowMs: 3_000,
  latencyMs: [100, 600],
});

app.listen(port, () => console.log(`Mock vendor listening on http://localhost:${port}`));
