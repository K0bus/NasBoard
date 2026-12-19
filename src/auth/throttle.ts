/**
 * Slows down password guessing: after `freeAttempts` failures for a key (IP, or username),
 * each further attempt must wait an exponentially growing delay. In memory: a restart resets it.
 */
export class LoginThrottle {
  private failures = new Map<string, { count: number; last: number }>();

  constructor(
    private readonly freeAttempts = 5,
    private readonly baseDelayMs = 2_000,
    private readonly maxDelayMs = 15 * 60_000,
    private readonly forgetAfterMs = 60 * 60_000,
  ) {}

  /** Milliseconds to wait before the next attempt for these keys (0 = allowed). */
  retryAfter(keys: string[], now = Date.now()): number {
    let wait = 0;
    for (const key of keys) {
      const f = this.failures.get(key);
      if (!f) continue;
      if (now - f.last > this.forgetAfterMs) {
        this.failures.delete(key);
        continue;
      }
      if (f.count < this.freeAttempts) continue;
      const delay = Math.min(
        this.maxDelayMs,
        this.baseDelayMs * 2 ** (f.count - this.freeAttempts),
      );
      wait = Math.max(wait, f.last + delay - now);
    }
    return Math.max(0, wait);
  }

  fail(keys: string[], now = Date.now()): void {
    for (const key of keys) {
      const f = this.failures.get(key);
      this.failures.set(key, { count: (f?.count ?? 0) + 1, last: now });
    }
    if (this.failures.size > 10_000) this.failures.clear(); // bound memory under a spray
  }

  succeed(keys: string[]): void {
    for (const key of keys) this.failures.delete(key);
  }
}
