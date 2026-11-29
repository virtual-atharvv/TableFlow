import { describe, expect, it, vi } from 'vitest';
import { createPgPool, createPrismaClient } from '../client.js';
import { withSystemDb, withSystemPrisma, withTenantDb, withTenantPrisma } from '../context.js';
import type pg from 'pg';
import type { PrismaClient } from '@prisma/client';

describe('DB context validation', () => {
  const validTenant = '019372a1-0000-7000-8000-000000000001';

  it('rejects invalid tenantId before acquiring connection', async () => {
    const fakePool = {
      connect: () => {
        throw new Error('Should not connect');
      },
    } as unknown as pg.Pool;

    await expect(withTenantDb(fakePool, 'not-a-uuid', async () => 'x')).rejects.toThrow(
      /Valid tenantId UUID is required/,
    );
    await expect(
      withTenantPrisma({} as unknown as PrismaClient, 'bad-id', async () => 'x'),
    ).rejects.toThrow(/Valid tenantId UUID is required/);
  });

  it('sets app.bypass_rls=off + tenant_id, commits on success, rolls back on error in withTenantDb', async () => {
    const queries: string[] = [];
    const release = vi.fn();
    const fakePool = {
      connect: async () => ({
        query: async (sql: string) => {
          queries.push(sql);
          return { rows: [] };
        },
        release,
      }),
    } as unknown as pg.Pool;

    const ok = await withTenantDb(fakePool, validTenant, async (c) => {
      await c.query('SELECT 1');
      return 42;
    });
    expect(ok).toBe(42);
    expect(queries).toEqual([
      'BEGIN',
      "SELECT set_config('app.bypass_rls', 'off', true)",
      "SELECT set_config('app.tenant_id', $1, true)",
      'SELECT 1',
      'COMMIT',
    ]);
    expect(release).toHaveBeenCalledTimes(1);

    queries.length = 0;
    await expect(
      withTenantDb(fakePool, validTenant, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(queries).toContain('ROLLBACK');
    expect(release).toHaveBeenCalledTimes(2);
  });

  it('sets app.bypass_rls=on and handles rollback in withSystemDb', async () => {
    const queries: string[] = [];
    const release = vi.fn();
    const fakePool = {
      connect: async () => ({
        query: async (sql: string) => {
          queries.push(sql);
          return { rows: [] };
        },
        release,
      }),
    } as unknown as pg.Pool;

    const res = await withSystemDb(fakePool, async () => 'sys');
    expect(res).toBe('sys');
    expect(queries).toContain("SELECT set_config('app.bypass_rls', 'on', true)");
    expect(queries).toContain('COMMIT');

    queries.length = 0;
    await expect(
      withSystemDb(fakePool, async () => {
        throw new Error('sys-fail');
      }),
    ).rejects.toThrow('sys-fail');
    expect(queries).toContain('ROLLBACK');
  });

  it('executes Prisma tenant and system transaction wrappers', async () => {
    const rawCalls: unknown[] = [];
    const fakeTx = {
      $executeRaw: async (...args: unknown[]) => {
        rawCalls.push(args);
        return 1;
      },
    };
    const fakePrisma = {
      $transaction: async (cb: (tx: typeof fakeTx) => Promise<unknown>) => cb(fakeTx),
    } as unknown as PrismaClient;

    expect(await withTenantPrisma(fakePrisma, validTenant, async () => 't-ok')).toBe('t-ok');
    expect(await withSystemPrisma(fakePrisma, async () => 's-ok')).toBe('s-ok');
    expect(rawCalls.length).toBe(3);
  });

  it('constructs pg pool and PrismaClient cleanly', async () => {
    const pool = createPgPool('postgresql://tableflow:tableflow@127.0.0.1:5432/tableflow', 5);
    expect(pool.options.max).toBe(5);
    await pool.end();

    const p1 = createPrismaClient();
    const p2 = createPrismaClient('postgresql://tableflow:tableflow@127.0.0.1:5432/tableflow');
    expect(p1).toBeDefined();
    expect(p2).toBeDefined();
    await p1.$disconnect();
    await p2.$disconnect();
  });
});
