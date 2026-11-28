import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { HealthResponseSchema, ReadyResponseSchema } from '@tableflow/shared';
import type { MetricsRegistry } from '../lib/metrics.js';
import type { RedisManager } from '../lib/redis.js';

export interface OpsRoutesDeps {
  readonly pool: pg.Pool;
  readonly redis: RedisManager;
  readonly metrics: MetricsRegistry;
  readonly allowDegradedRedis: boolean;
}

export function registerOpsRoutes(app: FastifyInstance, deps: OpsRoutesDeps): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/healthz',
    {
      config: { auth: { kind: 'public' } },
      schema: {
        tags: ['ops'],
        summary: 'Liveness probe',
        response: {
          200: HealthResponseSchema,
        },
      },
    },
    async () => {
      return {
        status: 'ok' as const,
        ts: new Date().toISOString(),
      };
    },
  );

  typed.get(
    '/readyz',
    {
      config: { auth: { kind: 'public' } },
      schema: {
        tags: ['ops'],
        summary: 'Readiness probe checking PostgreSQL and Redis',
        response: {
          200: ReadyResponseSchema,
          503: ReadyResponseSchema,
        },
      },
    },
    async (_request, reply) => {
      let pgUp = false;
      try {
        await deps.pool.query('SELECT 1');
        pgUp = true;
      } catch {
        pgUp = false;
      }

      const redisHealth = await deps.redis.checkHealth();
      const redisAcceptable =
        redisHealth === 'up' || (deps.allowDegradedRedis && redisHealth === 'degraded');
      const isReady = pgUp && redisAcceptable;

      const status = !isReady
        ? ('unavailable' as const)
        : redisHealth === 'degraded'
          ? ('degraded' as const)
          : ('ready' as const);

      return reply.code(isReady ? 200 : 503).send({
        status,
        ts: new Date().toISOString(),
        checks: {
          postgres: pgUp ? ('up' as const) : ('down' as const),
          redis: redisHealth,
        },
      });
    },
  );

  app.get(
    '/metrics',
    {
      config: { auth: { kind: 'internal' } },
      schema: { hide: true },
    },
    async (_request, reply) => {
      return reply
        .header('content-type', 'text/plain; version=0.0.4; charset=utf-8')
        .send(deps.metrics.renderPrometheus());
    },
  );
}
