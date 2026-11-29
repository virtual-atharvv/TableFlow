import type pg from 'pg';
import { withSystemDb } from '@tableflow/db';
import type { RedisManager } from './redis.js';

export const PUBLIC_CACHE_TTL_S = 3;

export async function getPublicMenuVersion(
  redis: RedisManager | undefined,
  slug: string,
): Promise<string> {
  const client = redis?.getClient() ?? null;
  if (client === null) {
    return '0';
  }
  try {
    return (await client.get(`tf:pub:menuver:${slug}`)) ?? '0';
  } catch {
    return '0';
  }
}

export async function getPublicCacheJson<T>(
  redis: RedisManager | undefined,
  key: string,
): Promise<T | null> {
  const client = redis?.getClient() ?? null;
  if (client === null) {
    return null;
  }
  try {
    const raw = await client.get(key);
    return raw !== null ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export async function setPublicCacheJson(
  redis: RedisManager | undefined,
  key: string,
  value: unknown,
  ttlSeconds = PUBLIC_CACHE_TTL_S,
): Promise<void> {
  const client = redis?.getClient() ?? null;
  if (client === null) {
    return;
  }
  try {
    await client.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  } catch {
    // Graceful bypass on cache write errors
  }
}

export async function invalidatePublicVenueCache(
  redis: RedisManager | undefined,
  pool: pg.Pool,
  venueId: string,
): Promise<void> {
  const client = redis?.getClient() ?? null;
  if (client === null) {
    return;
  }
  try {
    const slug = await withSystemDb(pool, async (db) => {
      const res = await db.query<{ slug: string }>(
        `SELECT slug FROM venues WHERE id = $1 LIMIT 1`,
        [venueId],
      );
      return res.rows[0]?.slug;
    });
    if (slug !== undefined) {
      await Promise.all([
        client.del(`tf:pub:venue:${slug}`),
        client.incr(`tf:pub:menuver:${slug}`),
      ]);
    }
  } catch {
    // Graceful bypass when cache invalidation fails
  }
}
