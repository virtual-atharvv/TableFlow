import type { Redis } from 'ioredis';
import { AppError, ErrorCode } from '@tableflow/shared';

export interface RateLimitRule {
  readonly limit: number;
  readonly windowSeconds: number;
}

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

const REDIS_SLIDING_LUA = `
local current = redis.call("INCR", KEYS[1])
if tonumber(current) == 1 then
  redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
end
local ttl = redis.call("TTL", KEYS[1])
return { current, ttl }
`;

interface MemoryBucket {
  count: number;
  resetAtMs: number;
}

export class RateLimiter {
  private readonly memoryBuckets = new Map<string, MemoryBucket>();

  constructor(private readonly getRedis: () => Redis | null) {}

  async consume(key: string, rule: RateLimitRule): Promise<RateLimitResult> {
    const redis = this.getRedis();
    if (redis !== null) {
      try {
        const res = (await redis.eval(
          REDIS_SLIDING_LUA,
          1,
          `rl:${key}`,
          String(rule.windowSeconds),
        )) as [number, number];
        const count = Number(res[0]);
        const ttl = Math.max(1, Number(res[1]));
        return {
          allowed: count <= rule.limit,
          remaining: Math.max(0, rule.limit - count),
          retryAfterSeconds: ttl,
        };
      } catch {
        // Fallback to local memory bucket on transient Redis failure
      }
    }

    const now = Date.now();
    const existing = this.memoryBuckets.get(key);
    if (existing === undefined || existing.resetAtMs <= now) {
      this.memoryBuckets.set(key, { count: 1, resetAtMs: now + rule.windowSeconds * 1000 });
      if (this.memoryBuckets.size > 10_000) {
        this.pruneExpired(now);
      }
      return {
        allowed: true,
        remaining: Math.max(0, rule.limit - 1),
        retryAfterSeconds: rule.windowSeconds,
      };
    }

    existing.count += 1;
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAtMs - now) / 1000));
    return {
      allowed: existing.count <= rule.limit,
      remaining: Math.max(0, rule.limit - existing.count),
      retryAfterSeconds,
    };
  }

  async enforce(key: string, rule: RateLimitRule): Promise<void> {
    const res = await this.consume(key, rule);
    if (!res.allowed) {
      throw new AppError({
        code: ErrorCode.RATE_LIMIT_EXCEEDED,
        httpStatus: 429,
        message: 'Too many requests; please retry shortly.',
        details: { retryAfterSeconds: res.retryAfterSeconds },
        retryable: true,
      });
    }
  }

  private pruneExpired(now: number): void {
    for (const [k, bucket] of this.memoryBuckets.entries()) {
      if (bucket.resetAtMs <= now) {
        this.memoryBuckets.delete(k);
      }
    }
  }
}
