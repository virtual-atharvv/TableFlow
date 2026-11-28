import { PrismaClient } from '@prisma/client';
import pg from 'pg';

export function createPgPool(connectionString: string, max = 20): pg.Pool {
  return new pg.Pool({
    connectionString,
    max,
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
