import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AppError,
  ErrorCode,
  EventEnvelopeSchema,
  parseRoom,
  Permission,
  SyncQuerySchema,
} from '@tableflow/shared';
import { withTenantDb } from '@tableflow/db';

export function registerSyncRoutes(app: FastifyInstance, pool: pg.Pool): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/v1/sync',
    {
      config: {
        auth: { kind: 'staff_or_device_or_guest', permissions: [Permission.ORDER_VIEW] },
      },
      schema: {
        tags: ['realtime'],
        summary: 'Resync missed room events since sequence number',
        querystring: SyncQuerySchema,
        response: {
          200: z.object({
            room: z.string(),
            events: z.array(EventEnvelopeSchema),
          }),
        },
      },
    },
    async (request) => {
      const actor = request.actor;
      const guest = request.guest;
      if (actor === undefined && guest === undefined) {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Authentication required',
        });
      }

      const parsedRoom = parseRoom(request.query.room);
      if (parsedRoom === null) {
        throw new AppError({
          code: ErrorCode.VALIDATION_ERROR,
          httpStatus: 400,
          message: 'Invalid room name',
        });
      }

      if (guest !== undefined) {
        let guestGameOk = false;
        if (parsedRoom.kind === 'game') {
          guestGameOk = await withTenantDb(pool, guest.tenantId, async (client) => {
            const gRes = await client.query<{ id: string }>(
              `SELECT gr.id
               FROM game_rooms gr
               LEFT JOIN game_players gp ON gp.room_id = gr.id AND gp.participant_id = $3
               WHERE gr.id = $1 AND gr.venue_id = $2
                 AND (gp.participant_id IS NOT NULL OR gr.status = 'lobby')
               LIMIT 1`,
              [parsedRoom.gameRoomId, guest.venueId, guest.participantId],
            );
            return gRes.rows.length > 0;
          });
        }
        const guestAllowed =
          (parsedRoom.kind === 'session' && parsedRoom.sessionId === guest.sessionId) ||
          (parsedRoom.kind === 'table' && parsedRoom.tableId === guest.tableId) ||
          (parsedRoom.kind === 'venue_channel' &&
            parsedRoom.channel === 'menu' &&
            parsedRoom.venueId === guest.venueId) ||
          guestGameOk;
        if (!guestAllowed) {
          throw new AppError({
            code: ErrorCode.AUTH_FORBIDDEN,
            httpStatus: 403,
            message: 'Guest is not authorized for this room',
          });
        }
      } else if (
        actor !== undefined &&
        (parsedRoom.kind === 'venue_channel' || parsedRoom.kind === 'station') &&
        actor.venueId !== null &&
        parsedRoom.venueId !== actor.venueId
      ) {
        throw new AppError({
          code: ErrorCode.AUTH_FORBIDDEN,
          httpStatus: 403,
          message: 'Actor is not authorized for this venue room',
        });
      }

      const tenantId = actor?.tenantId ?? guest?.tenantId;
      if (tenantId === undefined) {
        throw new AppError({
          code: ErrorCode.AUTH_UNAUTHORIZED,
          httpStatus: 401,
          message: 'Tenant context required',
        });
      }

      const rows = await withTenantDb(pool, tenantId, async (client) => {
        const res = await client.query<{
          id: string;
          seq: string;
          venue_id: string;
          room: string;
          type: string;
          payload: Record<string, unknown>;
          created_at: Date;
        }>(
          `SELECT id, seq::text, venue_id, room, type, payload, created_at
           FROM outbox_events
           WHERE room = $1 AND seq > $2
           ORDER BY seq ASC
           LIMIT 200`,
          [request.query.room, request.query.sinceSeq],
        );
        return res.rows;
      });

      const events = rows.flatMap((row) => {
        const parsed = EventEnvelopeSchema.safeParse({
          id: row.id,
          seq: Number(row.seq),
          room: row.room,
          type: row.type,
          ts: row.created_at.toISOString(),
          venueId: row.venue_id,
          payload: row.payload,
          v: 1,
        });
        return parsed.success ? [parsed.data] : [];
      });

      return {
        room: request.query.room,
        events,
      };
    },
  );
}
