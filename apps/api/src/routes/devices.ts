import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AppError,
  DeviceEnrollRequestSchema,
  ErrorCode,
  Permission,
  UuidSchema,
  uuidv7,
} from '@tableflow/shared';
import { withTenantDb } from '@tableflow/db';
import { generateOpaqueToken, sha256Hex } from '../lib/crypto.js';

export function registerDeviceRoutes(app: FastifyInstance, pool: pg.Pool): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/v1/devices',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.DEVICE_MANAGE] } },
      schema: {
        tags: ['devices'],
        summary: 'List enrolled tenant devices (KDS, staff tablets, cashier terminals)',
      },
    },
    async (request) => {
      const actor = request.actor;
      if (actor === undefined) {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Unauthorized',
        });
      }
      const rows = await withTenantDb(pool, actor.tenantId, async (client) => {
        const res = await client.query<{
          id: string;
          venue_id: string;
          kind: string;
          name: string;
          station_id: string | null;
          last_seen_at: Date | null;
          revoked_at: Date | null;
          created_at: Date;
        }>(
          `SELECT id, venue_id, kind, name, station_id, last_seen_at, revoked_at, created_at
           FROM devices ORDER BY created_at DESC`,
        );
        return res.rows;
      });
      return {
        devices: rows.map((d) => ({
          id: d.id,
          venueId: d.venue_id,
          kind: d.kind,
          name: d.name,
          stationId: d.station_id,
          lastSeenAt: d.last_seen_at?.toISOString() ?? null,
          revokedAt: d.revoked_at?.toISOString() ?? null,
        })),
      };
    },
  );

  typed.post(
    '/v1/devices/enroll',
    {
      config: {
        auth: { kind: 'staff', permissions: [Permission.DEVICE_MANAGE] },
      },
      schema: {
        tags: ['devices'],
        summary: 'Enroll a staff tablet, KDS, or cashier device',
        body: DeviceEnrollRequestSchema,
        response: {
          201: z.object({
            deviceId: UuidSchema,
            deviceToken: z.string(),
          }),
        },
      },
    },
    async (request, reply) => {
      const actor = request.actor;
      if (actor === undefined || actor.kind !== 'staff') {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Staff actor required',
        });
      }

      const rawToken = generateOpaqueToken(32);
      const tokenHash = sha256Hex(rawToken);
      const deviceId = uuidv7();

      await withTenantDb(pool, actor.tenantId, async (client) => {
        const venueRes = await client.query<{ id: string }>(
          `SELECT id FROM venues WHERE id = $1 LIMIT 1`,
          [request.body.venueId],
        );
        if (venueRes.rows.length === 0) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Venue not found',
          });
        }

        await client.query(
          `INSERT INTO devices (id, tenant_id, venue_id, kind, name, station_id, token_hash)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            deviceId,
            actor.tenantId,
            request.body.venueId,
            request.body.kind,
            request.body.name,
            request.body.stationId ?? null,
            tokenHash,
          ],
        );

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
           VALUES ($1, $2, $3, 'staff', 'device.enroll', 'device', $4::text, $5::jsonb, $6)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            deviceId,
            JSON.stringify({ kind: request.body.kind, name: request.body.name }),
            request.ip,
          ],
        );
      });

      return reply.code(201).send({ deviceId, deviceToken: rawToken });
    },
  );

  typed.post(
    '/v1/devices/:id/revoke',
    {
      config: {
        auth: { kind: 'staff', permissions: [Permission.DEVICE_MANAGE] },
      },
      schema: {
        tags: ['devices'],
        summary: 'Revoke an enrolled device token',
        params: z.object({ id: UuidSchema }),
        response: {
          200: z.object({ revoked: z.literal(true) }),
        },
      },
    },
    async (request) => {
      const actor = request.actor;
      if (actor === undefined || actor.kind !== 'staff') {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Staff actor required',
        });
      }

      await withTenantDb(pool, actor.tenantId, async (client) => {
        const res = await client.query(
          `UPDATE devices SET revoked_at = NOW(), updated_at = NOW()
           WHERE id = $1 AND revoked_at IS NULL`,
          [request.params.id],
        );
        if (res.rowCount === 0) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Active device not found',
          });
        }

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, ip)
           VALUES ($1, $2, $3, 'staff', 'device.revoke', 'device', $4::text, $5)`,
          [uuidv7(), actor.tenantId, actor.userId, request.params.id, request.ip],
        );
      });

      return { revoked: true as const };
    },
  );
}
