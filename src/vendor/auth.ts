import { createHash, timingSafeEqual } from 'node:crypto';

// Hashing first gives equal-length buffers, so timingSafeEqual never throws and the
// comparison time does not reveal how much of the key matched, or its length.
const digest = (value: string) => createHash('sha256').update(value).digest();

export function isValidApiKey(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  return timingSafeEqual(digest(provided), digest(expected));
}
