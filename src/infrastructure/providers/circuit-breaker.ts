export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  /** Outages in a row that open the circuit. 0 keeps it closed for good. */
  failureThreshold: number;
  openMs: number;
  now?: () => number;
}

/**
 * Stops calls to a provider that keeps failing (Part 22 §27). After `openMs` one trial call is let
 * through: it closes the circuit again or keeps it open. State is per process on purpose, so one
 * instance with a broken network does not cut off the others.
 */
export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;
  private trialRunning = false;

  constructor(private readonly options: CircuitBreakerOptions) {}

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  get state(): CircuitState {
    if (this.openedAt === null) return 'CLOSED';
    return this.now() - this.openedAt >= this.options.openMs ? 'HALF_OPEN' : 'OPEN';
  }

  /** Asks to make one call. The caller must report the result when this returns true. */
  tryAcquire(): boolean {
    const { state } = this;
    if (state === 'CLOSED') return true;
    if (state === 'OPEN' || this.trialRunning) return false;
    this.trialRunning = true;
    return true;
  }

  onSuccess(): void {
    this.failures = 0;
    this.openedAt = null;
    this.trialRunning = false;
  }

  onOutage(): void {
    this.failures += 1;
    this.trialRunning = false;
    const { failureThreshold } = this.options;
    if (failureThreshold > 0 && (this.openedAt !== null || this.failures >= failureThreshold)) {
      this.openedAt = this.now();
    }
  }
}
