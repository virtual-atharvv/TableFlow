import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import {
  getPublicCacheJson,
  getPublicMenuVersion,
  invalidatePublicVenueCache,
  setPublicCacheJson,
} from './public-cache.js';
import type { RedisManager } from './redis.js';

function fakePoolForSlug(slug: string | undefined): pg.Pool {
  return {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.startsWith('SELECT slug FROM venues')) {
          return { rows: slug !== undefined ? [{ slug }] : [] };
        }
        return { rows: [] };
      },
      release: vi.fn(),
    }),
  } as unknown as pg.Pool;
}

describe('public-cache helper', () => {
  it('bypasses cleanly when redis is undefined or client is null', async () => {
    const nullRedis = { getClient: () => null } as unknown as RedisManager;
    expect(await getPublicMenuVersion(undefined, 'spiceco')).toBe('0');
    expect(await getPublicMenuVersion(nullRedis, 'spiceco')).toBe('0');
    expect(await getPublicCacheJson(nullRedis, 'k')).toBeNull();
    await expect(setPublicCacheJson(nullRedis, 'k', { a: 1 })).resolves.toBeUndefined();
    await expect(
      invalidatePublicVenueCache(nullRedis, fakePoolForSlug('spiceco'), 'v1'),
    ).resolves.toBeUndefined();
  });

  it('reads, writes, invalidates, and handles redis command errors gracefully', async () => {
    const store = new Map<string, string>();
    const okRedis = {
      getClient: () => ({
        get: vi.fn(async (k: string) => store.get(k) ?? null),
        set: vi.fn(async (k: string, v: string) => {
          store.set(k, v);
          return 'OK';
        }),
        del: vi.fn(async (k: string) => (store.delete(k) ? 1 : 0)),
        incr: vi.fn(async (k: string) => {
          const next = Number(store.get(k) ?? '0') + 1;
          store.set(k, String(next));
          return next;
        }),
      }),
    } as unknown as RedisManager;

    expect(await getPublicMenuVersion(okRedis, 'spiceco')).toBe('0');
    await setPublicCacheJson(okRedis, 'tf:pub:venue:spiceco', { slug: 'spiceco' }, 5);
    expect(await getPublicCacheJson<{ slug: string }>(okRedis, 'tf:pub:venue:spiceco')).toEqual({
      slug: 'spiceco',
    });
    await invalidatePublicVenueCache(okRedis, fakePoolForSlug('spiceco'), 'venue-1');
    expect(await getPublicCacheJson(okRedis, 'tf:pub:venue:spiceco')).toBeNull();
    expect(await getPublicMenuVersion(okRedis, 'spiceco')).toBe('1');
    await invalidatePublicVenueCache(okRedis, fakePoolForSlug(undefined), 'missing');

    const errRedis = {
      getClient: () => ({
        get: vi.fn(async () => {
          throw new Error('redis down');
        }),
        set: vi.fn(async () => {
          throw new Error('redis down');
        }),
        del: vi.fn(async () => {
          throw new Error('redis down');
        }),
        incr: vi.fn(async () => 1),
      }),
    } as unknown as RedisManager;

    expect(await getPublicMenuVersion(errRedis, 'spiceco')).toBe('0');
    expect(await getPublicCacheJson(errRedis, 'k')).toBeNull();
    await expect(setPublicCacheJson(errRedis, 'k', { a: 1 })).resolves.toBeUndefined();
    await expect(
      invalidatePublicVenueCache(errRedis, fakePoolForSlug('spiceco'), 'v1'),
    ).resolves.toBeUndefined();
  });
});
