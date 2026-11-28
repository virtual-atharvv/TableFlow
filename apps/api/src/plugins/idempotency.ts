import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { AppError, ErrorCode, uuidv7 } from '@tableflow/shared';
import { withTenantDb } from '@tableflow/db';
import { sha256Hex } from '../lib/crypto.js';

declare module 'fastify' {
  interface FastifyRequest {
    idempotencyContext?: {
      readonly key: string;
      readonly scope: string;
      readonly tenantId: string;
      readonly requestHash: string;
      readonly replayed: boolean;
    };
  }
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function registerIdempotencyHooks(app: FastifyInstance, pool: pg.Pool): void {
  app.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
    if (!MUTATING_METHODS.has(request.method)) {
      return;
    }
    const rawKey = request.headers['idempotency-key'];
    const idempotencyKey = typeof rawKey === 'string' ? rawKey.trim() : '';
    const tenantId = request.actor?.tenantId ?? request.guest?.tenantId;
    if (idempotencyKey.length === 0 || tenantId === undefined) {
      return;
    }

    const scope = `${request.method}:${request.routeOptions.url ?? request.url}`;
    const requestHash = sha256Hex(
      JSON.stringify({
        method: request.method,
        url: request.url,
        body: request.body ?? null,
      }),
    );

    const existing = await withTenantDb(pool, tenantId, async (client) => {
      const res = await client.query<{
        request_hash: string;
        status_code: number;
        response: unknown;
      }>(
        `SELECT request_hash, status_code, response
         FROM idempotency_keys
         WHERE tenant_id = $1 AND scope = $2 AND key = $3 AND expires_at > NOW()
         LIMIT 1`,
        [tenantId, scope, idempotencyKey],
      );
      return res.rows[0];
    });

    if (existing !== undefined) {
      if (existing.request_hash !== requestHash) {
        throw new AppError({
          code: ErrorCode.CONFLICT_IDEMPOTENCY_MISMATCH,
          httpStatus: 409,
          message: 'Idempotency-Key reused with different request payload',
        });
      }
      request.idempotencyContext = {
        key: idempotencyKey,
        scope,
        tenantId,
        requestHash,
        replayed: true,
      };
      reply.header('Idempotency-Replayed', 'true');
      return reply.code(existing.status_code).send(existing.response);
    }

    request.idempotencyContext = {
      key: idempotencyKey,
      scope,
      tenantId,
      requestHash,
      replayed: false,
    };
    return undefined;
  });

  app.addHook('onSend', async (request: FastifyRequest, reply: FastifyReply, payload) => {
    const ctx = request.idempotencyContext;
    if (ctx === undefined || ctx.replayed || reply.statusCode >= 500) {
      return payload;
    }

    let parsedBody: unknown = null;
    if (typeof payload === 'string') {
      try {
        parsedBody = JSON.parse(payload);
      } catch {
        parsedBody = { raw: payload };
      }
    } else if (payload !== undefined && payload !== null) {
      parsedBody = payload;
    }

    await withTenantDb(pool, ctx.tenantId, async (client) => {
      await client.query(
        `INSERT INTO idempotency_keys (id, tenant_id, key, scope, request_hash, status_code, response, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NOW() + INTERVAL '24 hours')
         ON CONFLICT (tenant_id, scope, key) DO NOTHING`,
        [
          uuidv7(),
          ctx.tenantId,
          ctx.key,
          ctx.scope,
          ctx.requestHash,
          reply.statusCode,
          JSON.stringify(parsedBody),
        ],
      );
    }).catch(() => undefined);

    return payload;
  });
}
