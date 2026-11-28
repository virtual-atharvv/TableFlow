import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AppError,
  CursorPaginationQuerySchema,
  ErrorCode,
  Permission,
  UuidSchema,
} from '@tableflow/shared';
import { withTenantDb } from '@tableflow/db';

const AuditLogItemSchema = z.object({
  id: UuidSchema,
  actorId: UuidSchema.nullable(),
  actorType: z.string(),
  action: z.string(),
  entity: z.string(),
  entityId: z.string().nullable(),
  createdAt: z.string(),
});

export function registerAdminAuditRoutes(app: FastifyInstance, pool: pg.Pool): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/v1/admin/audit',
    {
      config: {
        auth: { kind: 'staff', permissions: [Permission.AUDIT_VIEW] },
      },
      schema: {
        tags: ['admin'],
        summary: 'List tenant audit logs (RBAC + RLS protected)',
        querystring: CursorPaginationQuerySchema.extend({
          action: z.string().min(1).max(100).optional(),
          entity: z.string().min(1).max(100).optional(),
          entityId: z.string().min(1).max(120).optional(),
        }),
        response: {
          200: z.object({
            items: z.array(AuditLogItemSchema),
            nextCursor: UuidSchema.nullable(),
          }),
        },
      },
    },
    async (request) => {
      const actor = request.actor;
      if (actor === undefined) {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Authentication required',
        });
      }

      const { cursor, limit, action, entity, entityId } = request.query;
      const rows = await withTenantDb(pool, actor.tenantId, async (client) => {
        const res = await client.query<{
          id: string;
          actor_id: string | null;
          actor_type: string;
          action: string;
          entity: string;
          entity_id: string | null;
          created_at: Date;
        }>(
          `SELECT id, actor_id, actor_type, action, entity, entity_id, created_at
           FROM audit_logs
           WHERE ($1::uuid IS NULL OR id < $1::uuid)
             AND ($2::text IS NULL OR action = $2::text)
             AND ($3::text IS NULL OR entity = $3::text)
             AND ($4::text IS NULL OR entity_id = $4::text)
           ORDER BY id DESC
           LIMIT $5`,
          [cursor ?? null, action ?? null, entity ?? null, entityId ?? null, limit + 1],
        );
        return res.rows;
      });

      const hasMore = rows.length > limit;
      const slice = hasMore ? rows.slice(0, limit) : rows;
      const lastItem = slice[slice.length - 1];

      return {
        items: slice.map((r) => ({
          id: r.id,
          actorId: r.actor_id,
          actorType: r.actor_type,
          action: r.action,
          entity: r.entity,
          entityId: r.entity_id,
          createdAt: r.created_at.toISOString(),
        })),
        nextCursor: hasMore && lastItem !== undefined ? lastItem.id : null,
      };
    },
  );
}
