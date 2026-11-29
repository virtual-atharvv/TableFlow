import type { BuiltApp } from '../app.js';

export function testRedisConfig(): {
  REDIS_URL: string;
  ALLOW_DEGRADED_REDIS: string;
} {
  return {
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
    ALLOW_DEGRADED_REDIS: process.env.ALLOW_DEGRADED_REDIS ?? 'true',
  };
}

/**
 * Flush only rate-limiter keys between independent integration test files so
 * sequential logins to shared seeded staff accounts don't bleed across suites.
 */
export async function resetTestRateLimits(built: BuiltApp): Promise<void> {
  const client = built.redis.getClient();
  if (client === null) {
    return;
  }
  const keys = await client.keys('rl:*');
  if (keys.length > 0) {
    await client.del(...keys);
  }
}
