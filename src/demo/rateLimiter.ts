export interface DemoRateLimiterOptions {
  perVisitorLimit?: number;
  perVisitorWindowMs?: number;
  /** Cap across all visitors, so the demo can't drain the Gemini quota. */
  globalLimit?: number;
  globalWindowMs?: number;
  /** Injectable clock, for tests. */
  now?: () => number;
}

export type RateLimitDecision =
  | { allowed: true }
  | { allowed: false; scope: "visitor" | "global"; retryAfterSeconds: number };

const HOUR_MS = 60 * 60 * 1000;

/**
 * Sliding-window limiter for demo alerts. State is in memory: it assumes a
 * single instance and starts fresh after a restart.
 */
export class DemoRateLimiter {
  private readonly perVisitorLimit: number;
  private readonly perVisitorWindowMs: number;
  private readonly globalLimit: number;
  private readonly globalWindowMs: number;
  private readonly now: () => number;
  /** Accepted requests, oldest first. Its length never exceeds globalLimit. */
  private accepted: Array<{ visitor: string; at: number }> = [];

  constructor(options: DemoRateLimiterOptions = {}) {
    this.perVisitorLimit = options.perVisitorLimit ?? 5;
    this.perVisitorWindowMs = options.perVisitorWindowMs ?? HOUR_MS;
    this.globalLimit = options.globalLimit ?? 100;
    this.globalWindowMs = options.globalWindowMs ?? 24 * HOUR_MS;
    this.now = options.now ?? Date.now;
  }

  /** Records and allows the request, or says when to retry. Rejected requests don't count. */
  take(visitor: string): RateLimitDecision {
    const t = this.now();
    this.accepted = this.accepted.filter((r) => r.at > t - this.globalWindowMs);

    const recent = this.accepted.filter(
      (r) => r.visitor === visitor && r.at > t - this.perVisitorWindowMs,
    );
    if (recent.length >= this.perVisitorLimit) {
      return this.reject("visitor", recent[0].at + this.perVisitorWindowMs - t);
    }
    if (this.accepted.length >= this.globalLimit) {
      return this.reject("global", this.accepted[0].at + this.globalWindowMs - t);
    }

    this.accepted.push({ visitor, at: t });
    return { allowed: true };
  }

  private reject(scope: "visitor" | "global", waitMs: number): RateLimitDecision {
    return { allowed: false, scope, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
  }
}
