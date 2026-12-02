import { z } from 'zod';

const numericString = (schema: z.ZodNumber) =>
  z.preprocess((val) => {
    if (val === undefined || val === '') return undefined;
    const n = Number(val);
    return Number.isNaN(n) ? val : n;
  }, schema);

const VendorEnv = z.object({
  VENDOR_API_KEY: z.string().min(8, 'VENDOR_API_KEY must be set (8+ characters)'),
  VENDOR_PORT: numericString(z.number().int().min(0).max(65_535)).default(4000),
  FAILURE_RATE: numericString(z.number().min(0).max(1)).default(0.2),
  SLOW_RATE: numericString(z.number().min(0).max(1)).default(0.05),
  IDEMPOTENCY_MAX_ENTRIES: numericString(z.number().int().min(1).max(1_000_000)).default(10_000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  SHUTDOWN_TIMEOUT_MS: numericString(z.number().int().min(100).max(60_000)).default(10_000),
});

export type VendorConfig = z.infer<typeof VendorEnv>;

export function loadVendorConfig(env: NodeJS.ProcessEnv): VendorConfig {
  const parsed = VendorEnv.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid vendor configuration:\n  ${problems.join('\n  ')}`);
  }
  return parsed.data;
}
