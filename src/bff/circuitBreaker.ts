export type CircuitState = 'closed' | 'open' | 'half-open';

export type CircuitBreakerOptions = {
  failureThreshold?: number;
  openMs?: number;
  now?: () => number;
};

export type CircuitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export class CircuitBreaker {
  constructor(_opts: CircuitBreakerOptions = {}) {}

  getState(): CircuitState {
    return 'closed';
  }

  allowRequest(): CircuitDecision {
    return { allowed: true };
  }

  recordSuccess(): void {}

  releaseProbe(): void {}

  recordFailure(): void {}
}
