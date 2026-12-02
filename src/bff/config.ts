import { z } from 'zod';

const numericString = (schema: z.ZodNumber) =>
  z.preprocess((val) => {
    if (val === undefined || val === '') return undefined;
    const n = Number(val);
    return Number.isNaN(n) ? val : n;
  }, schema);

const boolString = z.preprocess((val) => {
  if (val === undefined || val === '') return false;
  if (typeof val === 'boolean') return val;
  if (val === 'true' || val === '1') return true;
  if (val === 'false' || val === '0') return false;
  return val;
}, z.boolean());

const Env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    VENDOR_API_KEY: z.string().min(16, 'VENDOR_API_KEY must be set (16+ characters)'),
    VENDOR_BASE_URL: z.string().url(),
    ALLOW_INSECURE_VENDOR_URL: boolString.default(false),
    BFF_PORT: numericString(z.number().int().min(0).max(65_535)).default(3000),
    VENDOR_TIMEOUT_MS: numericString(z.number().int().min(50).max(30_000)).default(2000),
    VENDOR_MAX_RETRIES: numericString(z.number().int().min(0).max(5)).default(2),
    VENDOR_TOTAL_BUDGET_MS: numericString(z.number().int().min(100).max(60_000)).default(8000),
    BREAKER_FAILURE_THRESHOLD: numericString(z.number().int().min(1).max(100)).default(5),
    BREAKER_OPEN_MS: numericString(z.number().int().min(1_000).max(300_000)).default(10_000),
    WEB_DIST_DIR: z.string().min(1).optional(),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    LOG_FORMAT: z.enum(['json', 'emf']).default('json'),
    SHUTDOWN_TIMEOUT_MS: numericString(z.number().int().min(100).max(60_000)).default(10_000),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.NODE_ENV === 'production' && !cfg.VENDOR_BASE_URL.startsWith('https://') && !cfg.ALLOW_INSECURE_VENDOR_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['VENDOR_BASE_URL'],
        message: 'VENDOR_BASE_URL must use https:// in production unless ALLOW_INSECURE_VENDOR_URL=true',
      });
    }
  });

export type Config = z.infer<typeof Env>;

// Fail fast at startup rather than on the first user request.
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid BFF configuration:\n  ${problems.join('\n  ')}`);
  }
  return parsed.data;
}
