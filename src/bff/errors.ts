import type { ErrorCode } from '../shared/errors.js';

export type MappedError = {
  status: number;
  code: ErrorCode;
  message: string;
  retryAfterSeconds?: number;
};

export function toApiError(_err: unknown): MappedError {
  return { status: 500, code: 'INTERNAL_ERROR', message: 'Not implemented.' };
}
