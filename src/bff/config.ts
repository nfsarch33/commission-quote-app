import { z } from 'zod';

const Env = z.object({
  VENDOR_API_KEY: z.string().min(16, 'VENDOR_API_KEY must be set (16+ characters)'),
  VENDOR_BASE_URL: z.string().url(),
  BFF_PORT: z.coerce.number().int().positive().default(3000),
  VENDOR_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  VENDOR_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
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
