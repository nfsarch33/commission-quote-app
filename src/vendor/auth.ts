import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Keyed HMAC-SHA256 with a per-process ephemeral key normalises variable-length API keys
// to equal-length digests so timingSafeEqual never leaks key length or matching prefixes.
const EPHEMERAL_HMAC_KEY = randomBytes(32);
const digest = (value: string) => createHmac('sha256', EPHEMERAL_HMAC_KEY).update(value).digest();

export function isValidApiKey(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  return timingSafeEqual(digest(provided), digest(expected));
}
