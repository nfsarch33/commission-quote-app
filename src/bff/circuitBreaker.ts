export type CircuitState = 'closed' | 'open' | 'half-open';

export type CircuitBreakerOptions = {
  failureThreshold?: number;
  openMs?: number;
  now?: () => number;
};

export type CircuitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

// Consecutive-failure circuit breaker with an injected clock for deterministic tests.
export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly openMs: number;
  private readonly now: () => number;
  private state: CircuitState = 'closed';
  private consecutiveFailures = 0;
  private openedAt = 0;
  private probeInFlight = false;

  constructor(opts: CircuitBreakerOptions = {}) {
    this.failureThreshold = opts.failureThreshold ?? 5;
    this.openMs = opts.openMs ?? 10_000;
    this.now = opts.now ?? Date.now;
  }

  getState(): CircuitState {
    return this.state;
  }

  allowRequest(): CircuitDecision {
    if (this.state === 'closed') return { allowed: true };

    if (this.state === 'open') {
      const elapsed = this.now() - this.openedAt;
      if (elapsed >= this.openMs) {
        this.state = 'half-open';
        this.probeInFlight = true;
        return { allowed: true };
      }
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((this.openMs - elapsed) / 1000)),
      };
    }

    // half-open: allow only one probe at a time
    if (this.probeInFlight) {
      return { allowed: false, retryAfterSeconds: 1 };
    }
    this.probeInFlight = true;
    return { allowed: true };
  }

  recordSuccess(): void {
    this.state = 'closed';
    this.consecutiveFailures = 0;
    this.probeInFlight = false;
  }

  releaseProbe(): void {
    if (this.state === 'half-open') {
      this.probeInFlight = false;
    }
  }

  recordFailure(): void {
    if (this.state === 'half-open') {
      this.state = 'open';
      this.openedAt = this.now();
      this.probeInFlight = false;
      return;
    }

    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.state = 'open';
      this.openedAt = this.now();
    }
  }
}
