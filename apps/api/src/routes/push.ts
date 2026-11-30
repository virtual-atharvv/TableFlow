import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import { AppError, ErrorCode, Permission, UuidSchema, uuidv7, type ApiEnv } from '@tableflow/shared';
import { withTenantDb } from '@tableflow/db';
import { requireGuest, requireStaff } from '../plugins/auth.js';

export interface PushRoutesDeps {
  readonly pool: pg.Pool;
  readonly env: ApiEnv;
}

const PushSubscriptionInputSchema = z.object({
  venueId: UuidSchema.optional(),
  endpoint: z.string().url().max(1000),
  keys: z.object({
    p256dh: z.string().min(8).max(512),
    auth: z.string().min(8).max(512),
  }),
});

export function registerPushRoutes(app: FastifyInstance, deps: PushRoutesDeps): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/v1/staff/push/config',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.ORDER_VIEW] } },
      schema: {
        tags: ['push'],
        summary: 'Get Web Push VAPID public configuration for staff console',
        response: {
          200: z.object({
            enabled: z.boolean(),
            vapidPublicKey: z.string().nullable(),
          }),
        },
      },
    },
    async () => {
      const vapidPublicKey = deps.env.VAPID_PUBLIC_KEY ?? null;
      return {
        enabled: vapidPublicKey !== null && vapidPublicKey.length > 0,
        vapidPublicKey,
      };
    },
  );

  typed.post(
    '/v1/staff/push/subscriptions',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.ORDER_VIEW] } },
      schema: {
        tags: ['push'],
        summary: 'Register or refresh a Web Push subscription for background staff alerts',
        body: PushSubscriptionInputSchema,
        response: {
          201: z.object({
            id: UuidSchema,
            venueId: UuidSchema,
            actorKind: z.literal('staff'),
          }),
        },
      },
    },
    async (request, reply) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });
      const res = await withTenantDb(deps.pool, actor.tenantId, async (client) => {
        if (
          actor.venueId !== null &&
          request.body.venueId !== undefined &&
          actor.venueId !== request.body.venueId
        ) {
          throw new AppError({
            code: ErrorCode.AUTH_FORBIDDEN,
            httpStatus: 403,
            message: 'Forbidden venue scope',
          });
        }
        let targetVenueId = request.body.venueId ?? actor.venueId;
        if (targetVenueId === null) {
          const vRes = await client.query<{ id: string }>(
            `SELECT id FROM venues ORDER BY created_at ASC LIMIT 1`,
          );
          targetVenueId = vRes.rows[0]?.id ?? null;
        }
        if (targetVenueId === null) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Venue not found',
          });
        }

        const upRes = await client.query<{ id: string }>(
          `INSERT INTO push_subscriptions (
             id, tenant_id, venue_id, user_id, session_id, actor_kind, endpoint, p256dh, auth_secret
           )
           VALUES ($1, $2, $3, $4, NULL, 'staff', $5, $6, $7)
           ON CONFLICT (tenant_id, endpoint)
           DO UPDATE SET
             venue_id = EXCLUDED.venue_id,
             user_id = EXCLUDED.user_id,
             actor_kind = 'staff',
             p256dh = EXCLUDED.p256dh,
             auth_secret = EXCLUDED.auth_secret
           RETURNING id`,
          [
            uuidv7(),
            actor.tenantId,
            targetVenueId,
            actor.userId,
            request.body.endpoint,
            request.body.keys.p256dh,
            request.body.keys.auth,
          ],
        );

        return {
          id: upRes.rows[0]?.id ?? uuidv7(),
          venueId: targetVenueId,
          actorKind: 'staff' as const,
        };
      });

      return reply.code(201).send(res);
    },
  );

  typed.delete(
    '/v1/staff/push/subscriptions',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.ORDER_VIEW] } },
      schema: {
        tags: ['push'],
        summary: 'Remove a registered staff Web Push subscription',
        body: z.object({ endpoint: z.string().url().max(1000) }),
        response: { 200: z.object({ deleted: z.boolean() }) },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });
      const deleted = await withTenantDb(deps.pool, actor.tenantId, async (client) => {
        const res = await client.query(
          `DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2 AND actor_kind = 'staff'`,
          [actor.userId, request.body.endpoint],
        );
        return (res.rowCount ?? 0) > 0;
      });
      return { deleted };
    },
  );

  typed.post(
    '/v1/guest/push/subscriptions',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['push'],
        summary: 'Register optional guest Web Push subscription for ready/bill notifications',
        body: PushSubscriptionInputSchema.omit({ venueId: true }),
        response: {
          201: z.object({
            id: UuidSchema,
            sessionId: UuidSchema,
            actorKind: z.literal('guest'),
          }),
        },
      },
    },
    async (request, reply) => {
      const guest = requireGuest(request, 'Unauthorized');
      const res = await withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const upRes = await client.query<{ id: string }>(
          `INSERT INTO push_subscriptions (
             id, tenant_id, venue_id, user_id, session_id, actor_kind, endpoint, p256dh, auth_secret
           )
           VALUES ($1, $2, $3, NULL, $4, 'guest', $5, $6, $7)
           ON CONFLICT (tenant_id, endpoint)
           DO UPDATE SET
             venue_id = EXCLUDED.venue_id,
             session_id = EXCLUDED.session_id,
             actor_kind = 'guest',
             p256dh = EXCLUDED.p256dh,
             auth_secret = EXCLUDED.auth_secret
           RETURNING id`,
          [
            uuidv7(),
            guest.tenantId,
            guest.venueId,
            guest.sessionId,
            request.body.endpoint,
            request.body.keys.p256dh,
            request.body.keys.auth,
          ],
        );
        return {
          id: upRes.rows[0]?.id ?? uuidv7(),
          sessionId: guest.sessionId,
          actorKind: 'guest' as const,
        };
      });
      return reply.code(201).send(res);
    },
  );
}
