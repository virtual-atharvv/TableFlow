import { describe, expect, it } from 'vitest';
import { withTenantDb } from '../context.js';
import type pg from 'pg';

describe('DB context validation', () => {
  it('rejects invalid tenantId before acquiring connection', async () => {
    const fakePool = {
      connect: () => {
        throw new Error('Should not connect');
      },
    } as unknown as pg.Pool;

    await expect(withTenantDb(fakePool, 'not-a-uuid', async () => 'x')).rejects.toThrow(
      /Valid tenantId UUID is required/,
    );
  });
});
