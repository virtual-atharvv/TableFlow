import type { Server as HttpServer } from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import type pg from 'pg';
import type { Logger } from 'pino';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import {
  DeviceActorSchema,
  getPermissionsForRole,
  parseRoom,
  resolveWsTransports,
  RoleSchema,
  UuidSchema,
  type ApiEnv,
  type DeviceActor,
  type GuestActor,
  type StaffActor,
} from '@tableflow/shared';
import { withSystemDb } from '@tableflow/db';
import { isAllowedCorsOrigin } from '../lib/cors.js';
import { sha256Hex, verifyAccessToken } from '../lib/crypto.js';
import type { MetricsRegistry } from '../lib/metrics.js';
import { verifyGuestToken } from '../lib/qr.js';
import type { RedisManager } from '../lib/redis.js';
import { markPlayerDisconnected, markPlayerPresent } from './game-presence.js';

type SocketActor = StaffActor | DeviceActor | GuestActor;

interface SocketData {
  actor?: SocketActor;
  joinedGameRooms?: Set<string>;
}

export interface RealtimeGatewayDeps {
  readonly httpServer: HttpServer;
  readonly env: ApiEnv;
  readonly pool: pg.Pool;
  readonly redisManager: RedisManager;
  readonly metrics: MetricsRegistry;
  readonly logger: Logger;
}

function isActorAuthorizedForRoom(
  actor: SocketActor,
  room: string,
  venueBelongsToTenant: boolean,
  guestGameAllowed: boolean,
): boolean {
  const parsed = parseRoom(room);
  if (parsed === null) {
    return false;
  }

  if (actor.kind === 'guest') {
    if (parsed.kind === 'session') {
      return parsed.sessionId === actor.sessionId;
    }
    if (parsed.kind === 'table') {
      return parsed.tableId === actor.tableId;
    }
    if (parsed.kind === 'venue_channel' && parsed.channel === 'menu') {
      return parsed.venueId === actor.venueId;
    }
    if (parsed.kind === 'game') {
      return guestGameAllowed;
    }
    return false;
  }

  if (parsed.kind === 'venue_channel' || parsed.kind === 'station') {
    if (!venueBelongsToTenant) {
      return false;
    }
    if (actor.venueId !== null && actor.venueId !== parsed.venueId) {
      return false;
    }
    if (actor.kind === 'device' && actor.deviceKind === 'kds') {
      return parsed.kind === 'station' && actor.stationId === parsed.stationId;
    }
    return true;
  }

  return venueBelongsToTenant;
}

export interface RealtimeGatewayHandle {
  readonly io: SocketIOServer;
  readonly closeAdapter: () => Promise<void>;
}

export async function createRealtimeGateway(
  deps: RealtimeGatewayDeps,
): Promise<RealtimeGatewayHandle> {
  const io = new SocketIOServer(deps.httpServer, {
    cors: {
      origin: (origin, cb) => {
        cb(null, origin === undefined || isAllowedCorsOrigin(origin, deps.env));
      },
      credentials: true,
    },
    transports: resolveWsTransports(deps.env),
    pingInterval: 25_000,
    pingTimeout: 20_000,
    maxHttpBufferSize: 100 * 1024,
  });

  const redisClient = deps.redisManager.getClient();
  let closeAdapter = async (): Promise<void> => {};
  if (redisClient !== null) {
    let closing = false;
    // Duplicated pub/sub clients must enable offline queue and connect before attaching
    // the adapter, because @socket.io/redis-adapter calls psubscribe immediately.
    const pubClient = redisClient.duplicate({
      lazyConnect: true,
      enableOfflineQueue: true,
      retryStrategy: (times) => (closing ? null : Math.min(times * 200, 2000)),
    });
    const subClient = redisClient.duplicate({
      lazyConnect: true,
      enableOfflineQueue: true,
      retryStrategy: (times) => (closing ? null : Math.min(times * 200, 2000)),
    });
    pubClient.on('error', (err) => {
      deps.logger.warn({ err: err.message }, 'Socket.IO Redis pubClient error');
    });
    subClient.on('error', (err) => {
      deps.logger.warn({ err: err.message }, 'Socket.IO Redis subClient error');
    });

    const closeClientSafely = async (client: typeof pubClient): Promise<void> => {
      if (client.status === 'ready') {
        await client.quit().catch(() => {
          client.disconnect(false);
        });
      } else {
        client.disconnect(false);
      }
    };

    try {
      await Promise.all([pubClient.connect(), subClient.connect()]);
      io.adapter(createAdapter(pubClient, subClient));
      closeAdapter = async () => {
        closing = true;
        await Promise.all([closeClientSafely(pubClient), closeClientSafely(subClient)]);
      };
    } catch (err) {
      closing = true;
      await Promise.all([closeClientSafely(pubClient), closeClientSafely(subClient)]);
      if (!deps.env.ALLOW_DEGRADED_REDIS) {
        throw err;
      }
      deps.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Socket.IO Redis adapter connection failed; falling back to local adapter',
      );
    }
  }

  io.use((socket: Socket, next) => {
    void (async () => {
      try {
        const authPayload = socket.handshake.auth as {
          token?: unknown;
          deviceToken?: unknown;
          guestToken?: unknown;
        };
        if (typeof authPayload.guestToken === 'string' && authPayload.guestToken.length > 0) {
          const guest = await verifyGuestToken(
            authPayload.guestToken,
            deps.env.GUEST_SESSION_SECRET,
          );
          (socket.data as SocketData).actor = guest;
          next();
          return;
        }
        if (typeof authPayload.token === 'string' && authPayload.token.length > 0) {
          const actor = await verifyAccessToken(authPayload.token, deps.env.JWT_ACCESS_SECRET);
          (socket.data as SocketData).actor = actor;
          next();
          return;
        }

        if (typeof authPayload.deviceToken === 'string' && authPayload.deviceToken.length > 0) {
          const tokenHash = sha256Hex(authPayload.deviceToken);
          const device = await withSystemDb(deps.pool, async (client) => {
            const res = await client.query<{
              id: string;
              tenant_id: string;
              venue_id: string;
              kind: 'staff_tablet' | 'kds' | 'cashier';
              station_id: string | null;
              revoked_at: Date | null;
            }>(
              `SELECT id, tenant_id, venue_id, kind, station_id, revoked_at
               FROM devices WHERE token_hash = $1 LIMIT 1`,
              [tokenHash],
            );
            return res.rows[0];
          });
          if (device === undefined || device.revoked_at !== null) {
            next(new Error('Unauthorized device'));
            return;
          }
          const role = RoleSchema.parse(
            device.kind === 'kds' ? 'kitchen' : device.kind === 'cashier' ? 'cashier' : 'waiter',
          );
          (socket.data as SocketData).actor = DeviceActorSchema.parse({
            kind: 'device',
            deviceId: device.id,
            tenantId: device.tenant_id,
            venueId: device.venue_id,
            deviceKind: device.kind,
            stationId: device.station_id,
            role,
            permissions: [...getPermissionsForRole(role)],
          });
          next();
          return;
        }

        next(new Error('Authentication required'));
      } catch {
        next(new Error('Invalid authentication token'));
      }
    })();
  });

  io.on('connection', (socket) => {
    deps.metrics.setWsConnectionsActive(io.engine.clientsCount);
    const data = socket.data as SocketData;

    socket.on(
      'room:join',
      async (
        room: unknown,
        ack?: (res: { ok: boolean; error?: string }) => void,
      ) => {
        if (typeof room !== 'string' || data.actor === undefined) {
          ack?.({ ok: false, error: 'Unauthorized' });
          return;
        }

        const parsed = parseRoom(room);
        if (parsed === null) {
          ack?.({ ok: false, error: 'Invalid room' });
          return;
        }

        let venueBelongsToTenant = false;
        let guestGameAllowed = false;
        if (parsed.kind === 'venue_channel' || parsed.kind === 'station') {
          const venueId = parsed.venueId;
          const actorTenantId = data.actor.tenantId;
          venueBelongsToTenant = await withSystemDb(deps.pool, async (client) => {
            const res = await client.query<{ id: string }>(
              `SELECT id FROM venues WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
              [venueId, actorTenantId],
            );
            return res.rows.length > 0;
          });
        } else if (parsed.kind === 'game' && data.actor.kind === 'guest') {
          const roomId = parsed.gameRoomId;
          const guestActor = data.actor;
          guestGameAllowed = await withSystemDb(deps.pool, async (client) => {
            const res = await client.query<{ id: string }>(
              `SELECT gr.id
               FROM game_rooms gr
               LEFT JOIN game_players gp ON gp.room_id = gr.id AND gp.participant_id = $3
               WHERE gr.id = $1 AND gr.venue_id = $2
                 AND (gp.participant_id IS NOT NULL OR gr.status = 'lobby')
               LIMIT 1`,
              [roomId, guestActor.venueId, guestActor.participantId],
            );
            return res.rows.length > 0;
          });
        }

        if (!isActorAuthorizedForRoom(data.actor, room, venueBelongsToTenant, guestGameAllowed)) {
          ack?.({ ok: false, error: 'Forbidden room' });
          return;
        }

        await socket.join(room);
        if (parsed.kind === 'game' && data.actor.kind === 'guest') {
          if (data.joinedGameRooms === undefined) {
            data.joinedGameRooms = new Set<string>();
          }
          data.joinedGameRooms.add(parsed.gameRoomId);
          await markPlayerPresent(deps.pool, deps.redisManager, {
            roomId: parsed.gameRoomId,
            participantId: data.actor.participantId,
            forfeitMs: deps.env.GAME_FORFEIT_MS,
            socketId: socket.id,
          }).catch(() => undefined);
        }
        ack?.({ ok: true });
      },
    );

    socket.on('game:heartbeat', (payload: unknown) => {
      if (data.actor?.kind !== 'guest') {
        return;
      }
      const rawRoomId =
        typeof payload === 'object' && payload !== null && 'roomId' in payload
          ? (payload as { roomId: unknown }).roomId
          : null;
      const parsedId = UuidSchema.safeParse(rawRoomId);
      if (!parsedId.success) {
        return;
      }
      if (data.joinedGameRooms === undefined) {
        data.joinedGameRooms = new Set<string>();
      }
      data.joinedGameRooms.add(parsedId.data);
      void markPlayerPresent(deps.pool, deps.redisManager, {
        roomId: parsedId.data,
        participantId: data.actor.participantId,
        forfeitMs: deps.env.GAME_FORFEIT_MS,
        socketId: socket.id,
      }).catch(() => undefined);
    });

    socket.on('disconnect', () => {
      deps.metrics.setWsConnectionsActive(io.engine.clientsCount);
      if (data.actor?.kind === 'guest' && data.joinedGameRooms !== undefined) {
        const participantId = data.actor.participantId;
        for (const roomId of data.joinedGameRooms) {
          void markPlayerDisconnected(deps.pool, deps.redisManager, {
            roomId,
            participantId,
            forfeitMs: deps.env.GAME_FORFEIT_MS,
            socketId: socket.id,
          }).catch(() => undefined);
        }
      }
    });
  });

  return { io, closeAdapter };
}
