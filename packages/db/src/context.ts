import type { Prisma, PrismaClient } from '@prisma/client';
import type pg from 'pg';
import { AppError, ErrorCode, UuidSchema } from '@tableflow/shared';

export async function withTenantDb<T>(
  pool: pg.Pool,
  tenantId: string,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const parsed = UuidSchema.safeParse(tenantId);
  if (!parsed.success) {
    throw new AppError({
      code: ErrorCode.TENANT_CONTEXT_MISSING,
      httpStatus: 400,
      message: 'Valid tenantId UUID is required',
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.bypass_rls', 'off', true)");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [parsed.data]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function withSystemDb<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.bypass_rls', 'on', true)");
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function withTenantPrisma<T>(
  prisma: PrismaClient,
  tenantId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const parsed = UuidSchema.safeParse(tenantId);
  if (!parsed.success) {
    throw new AppError({
      code: ErrorCode.TENANT_CONTEXT_MISSING,
      httpStatus: 400,
      message: 'Valid tenantId UUID is required',
    });
  }

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'off', true)`;
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${parsed.data}, true)`;
    return fn(tx);
  });
}

export async function withSystemPrisma<T>(
  prisma: PrismaClient,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
    return fn(tx);
  });
}
