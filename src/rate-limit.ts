/** Sliding-window limiter: at most `perMinute` calls in any 60s window. */
export class RateLimiter {
  private calls: number[] = [];

  constructor(private perMinute: number, private now: () => number = Date.now) {}

  /** Returns 0 if allowed (and records the call), else seconds to wait. */
  take(): number {
    const t = this.now();
    this.calls = this.calls.filter((c) => t - c < 60_000);
    if (this.calls.length >= this.perMinute) return Math.ceil((60_000 - (t - this.calls[0])) / 1000);
    this.calls.push(t);
    return 0;
  }
}
