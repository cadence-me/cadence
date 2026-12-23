export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
};

export type InMemoryRateLimiterOptions = {
  maxAttempts: number;
  windowMs: number;
  maxBuckets?: number;
  now?: () => number;
};

const DEFAULT_MAX_BUCKETS = 10_000;

type RateLimitBucket = {
  attempts: number;
  resetAt: number;
};

export class InMemoryRateLimiter {
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly maxBuckets: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, RateLimitBucket>();

  constructor(options: InMemoryRateLimiterOptions) {
    if (!Number.isInteger(options.maxAttempts) || options.maxAttempts < 1) {
      throw new Error("Rate limiter maxAttempts must be a positive integer.");
    }

    if (!Number.isInteger(options.windowMs) || options.windowMs < 1) {
      throw new Error("Rate limiter windowMs must be a positive integer.");
    }

    const maxBuckets = options.maxBuckets ?? DEFAULT_MAX_BUCKETS;
    if (!Number.isInteger(maxBuckets) || maxBuckets < 1) {
      throw new Error("Rate limiter maxBuckets must be a positive integer.");
    }

    this.maxAttempts = options.maxAttempts;
    this.windowMs = options.windowMs;
    this.maxBuckets = maxBuckets;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.buckets.size;
  }

  check(key: string): RateLimitResult {
    const bucket = this.readBucket(key);

    return this.toResult(bucket, false);
  }

  recordFailure(key: string): RateLimitResult {
    const currentTime = this.now();
    const bucket = this.readBucket(key, currentTime);

    if (!this.buckets.has(key) && this.buckets.size >= this.maxBuckets) {
      this.pruneExpired(currentTime);
      while (this.buckets.size >= this.maxBuckets) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey === undefined) break;
        this.buckets.delete(oldestKey);
      }
    }

    bucket.attempts += 1;
    this.buckets.set(key, bucket);

    return this.toResult(bucket, true);
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  clear(): void {
    this.buckets.clear();
  }

  private pruneExpired(currentTime: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= currentTime) {
        this.buckets.delete(key);
      }
    }
  }

  private readBucket(key: string, currentTime = this.now()): RateLimitBucket {
    const existing = this.buckets.get(key);

    if (!existing || existing.resetAt <= currentTime) {
      if (existing) {
        this.buckets.delete(key);
      }
      return {
        attempts: 0,
        resetAt: currentTime + this.windowMs,
      };
    }

    return existing;
  }

  private toResult(
    bucket: RateLimitBucket,
    allowCurrentAttempt: boolean,
  ): RateLimitResult {
    const remaining = Math.max(0, this.maxAttempts - bucket.attempts);

    return {
      allowed: allowCurrentAttempt
        ? bucket.attempts <= this.maxAttempts
        : bucket.attempts < this.maxAttempts,
      limit: this.maxAttempts,
      remaining,
      resetAt: bucket.resetAt,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((bucket.resetAt - this.now()) / 1000),
      ),
    };
  }
}
