import { PrismaClient } from '@prisma/client';
import pg from 'pg';

export function createPgPool(connectionString: string, max?: number): pg.Pool {
  const configuredMax = Number(process.env['PG_POOL_MAX'] ?? '50');
  const poolMax =
    max ?? (Number.isFinite(configuredMax) ? Math.min(80, Math.max(10, Math.trunc(configuredMax))) : 50);
  return new pg.Pool({
    connectionString,
    max: poolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

export function createPrismaClient(databaseUrl?: string): PrismaClient {
  return new PrismaClient(
    databaseUrl !== undefined
      ? {
          datasources: { db: { url: databaseUrl } },
        }
      : undefined,
  );
}
