import type pg from 'pg';
import type { Logger } from 'pino';
import { withSystemDb } from '@tableflow/db';
import {
  buildPairCooldownKey,
  computePresenceTtlSeconds,
  evaluateForfeitRewardEligibility,
  evaluateGameRoomDisconnectTransition,
  type PresencePlayerSnapshot,
} from '@tableflow/games';
import { uuidv7 } from '@tableflow/shared';
import type { RedisManager } from '../lib/redis.js';

export function presenceKey(roomId: string, participantId: string): string {
  return `tf:game:presence:${roomId}:${participantId}`;
}

export function socketsSetKey(roomId: string, participantId: string): string {
  return `tf:game:sockets:${roomId}:${participantId}`;
}

export interface GamePresenceConfig {
  readonly forfeitMs: number;
  readonly minMovesForReward: number;
  readonly pairCooldownSeconds: number;
}

/**
 * Refreshes Redis presence TTL (`tf:game:presence:<roomId>:<participantId>`) and clears any
 * active PostgreSQL disconnect deadline when a player connects, joins, sends a heartbeat, or moves.
 */
export async function markPlayerPresent(
  pool: pg.Pool,
  redis: RedisManager,
  input: {
    readonly roomId: string;
    readonly participantId: string;
    readonly forfeitMs: number;
    readonly socketId?: string;
    readonly graceTtlMs?: number;
  },
): Promise<boolean> {
  const client = redis.getClient();
  const ttlS =
    input.graceTtlMs !== undefined
      ? Math.max(2, Math.ceil(input.graceTtlMs / 1000))
      : computePresenceTtlSeconds(input.forfeitMs);
  if (client !== null && client.status === 'ready') {
    try {
      await client.set(presenceKey(input.roomId, input.participantId), '1', 'EX', ttlS);
      if (input.socketId !== undefined) {
        const sk = socketsSetKey(input.roomId, input.participantId);
        await client.sadd(sk, input.socketId);
        await client.expire(sk, Math.max(ttlS * 2, 15));
      }
    } catch {
      // Redis best-effort; Postgres authority below remains intact
    }
  }

  return withSystemDb(pool, async (db) => {
    const roomRes = await db.query<{
      id: string;
      tenant_id: string;
      venue_id: string;
      status: string;
      mode: string;
      state_snapshot: Record<string, unknown>;
    }>(
      `SELECT id, tenant_id, venue_id, status, mode, state_snapshot
       FROM game_rooms
       WHERE id = $1
       FOR UPDATE`,
      [input.roomId],
    );
    const room = roomRes.rows[0];
    if (room === undefined || room.status !== 'active' || room.mode === 'solo') {
      return false;
    }

    const cleared = await db.query<{ participant_id: string }>(
      `UPDATE game_players
       SET disconnected_at = NULL,
           disconnect_deadline_at = NULL
       WHERE room_id = $1
         AND participant_id = $2
         AND (disconnected_at IS NOT NULL OR disconnect_deadline_at IS NOT NULL)
       RETURNING participant_id`,
      [input.roomId, input.participantId],
    );
    if (cleared.rows.length === 0) {
      return false;
    }

    const minRes = await db.query<{ earliest: Date | null }>(
      `SELECT MIN(disconnect_deadline_at) AS earliest
       FROM game_players
       WHERE room_id = $1 AND disconnect_deadline_at IS NOT NULL`,
      [input.roomId],
    );
    const earliest = minRes.rows[0]?.earliest ?? null;
    await db.query(
      `UPDATE game_rooms
       SET disconnect_deadline_at = $2, updated_at = NOW()
       WHERE id = $1`,
      [input.roomId, earliest],
    );

    const turnRaw =
      room.state_snapshot['movesCount'] ??
      room.state_snapshot['currentRound'] ??
      room.state_snapshot['moveCount'] ??
      0;
    const turn = typeof turnRaw === 'number' && Number.isFinite(turnRaw) ? Math.max(0, turnRaw) : 0;

    await db.query(
      `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
       VALUES ($1, $2, $3, $4, 'game.state', $5::jsonb)`,
      [
        uuidv7(),
        room.tenant_id,
        room.venue_id,
        `game:${room.id}`,
        JSON.stringify({
          roomId: room.id,
          turn,
          event: 'player_reconnected',
          participantId: input.participantId,
          disconnectDeadlineAt: earliest !== null ? earliest.toISOString() : null,
        }),
      ],
    );
    return true;
  });
}

/**
 * Removes socket registration and, if the participant has no remaining active sockets
 * in the game room, persists a Postgres `disconnect_deadline_at` and notifies the room.
 */
export async function markPlayerDisconnected(
  pool: pg.Pool,
  redis: RedisManager,
  input: {
    readonly roomId: string;
    readonly participantId: string;
    readonly forfeitMs: number;
    readonly socketId?: string;
    readonly force?: boolean;
  },
): Promise<boolean> {
  const client = redis.getClient();
  if (client !== null && client.status === 'ready') {
    try {
      const sk = socketsSetKey(input.roomId, input.participantId);
      if (input.socketId !== undefined) {
        await client.srem(sk, input.socketId);
      }
      const remainingSockets = input.force === true ? 0 : await client.scard(sk);
      if (remainingSockets > 0) {
        return false;
      }
      await client.del(presenceKey(input.roomId, input.participantId));
    } catch {
      // Proceed to persist deadline cleanly in Postgres
    }
  }

  return withSystemDb(pool, async (db) => {
    const roomRes = await db.query<{
      id: string;
      tenant_id: string;
      venue_id: string;
      status: string;
      mode: string;
      state_snapshot: Record<string, unknown>;
    }>(
      `SELECT id, tenant_id, venue_id, status, mode, state_snapshot
       FROM game_rooms
       WHERE id = $1
       FOR UPDATE`,
      [input.roomId],
    );
    const room = roomRes.rows[0];
    if (room === undefined || room.status !== 'active' || room.mode === 'solo') {
      return false;
    }

    const updated = await db.query<{ disconnect_deadline_at: Date }>(
      `UPDATE game_players
       SET disconnected_at = COALESCE(disconnected_at, NOW()),
           disconnect_deadline_at = COALESCE(
             disconnect_deadline_at,
             NOW() + ($3 * INTERVAL '1 millisecond')
           )
       WHERE room_id = $1
         AND participant_id = $2
       RETURNING disconnect_deadline_at`,
      [input.roomId, input.participantId, Math.max(200, input.forfeitMs)],
    );
    const playerDeadline = updated.rows[0]?.disconnect_deadline_at;
    if (playerDeadline === undefined) {
      return false;
    }

    const minRes = await db.query<{ earliest: Date | null }>(
      `SELECT MIN(disconnect_deadline_at) AS earliest
       FROM game_players
       WHERE room_id = $1 AND disconnect_deadline_at IS NOT NULL`,
      [input.roomId],
    );
    const earliest = minRes.rows[0]?.earliest ?? playerDeadline;
    await db.query(
      `UPDATE game_rooms
       SET disconnect_deadline_at = $2, updated_at = NOW()
       WHERE id = $1`,
      [input.roomId, earliest],
    );

    const turnRaw =
      room.state_snapshot['movesCount'] ??
      room.state_snapshot['currentRound'] ??
      room.state_snapshot['moveCount'] ??
      0;
    const turn = typeof turnRaw === 'number' && Number.isFinite(turnRaw) ? Math.max(0, turnRaw) : 0;

    await db.query(
      `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
       VALUES ($1, $2, $3, $4, 'game.state', $5::jsonb)`,
      [
        uuidv7(),
        room.tenant_id,
        room.venue_id,
        `game:${room.id}`,
        JSON.stringify({
          roomId: room.id,
          turn,
          event: 'player_disconnected',
          participantId: input.participantId,
          disconnectDeadlineAt: playerDeadline.toISOString(),
        }),
      ],
    );
    return true;
  });
}

/**
 * Fallback detector for abrupt API node crashes where socket `disconnect` never fired:
 * scans active non-solo players with missing Redis presence keys and starts their deadline.
 */
async function detectExpiredRedisPresence(
  pool: pg.Pool,
  redis: RedisManager,
  forfeitMs: number,
): Promise<void> {
  const client = redis.getClient();
  if (client === null || client.status !== 'ready') {
    return;
  }

  const rows = await withSystemDb(pool, async (db) => {
    const res = await db.query<{ room_id: string; participant_id: string }>(
      `SELECT gr.id AS room_id, gp.participant_id
       FROM game_rooms gr
       JOIN game_players gp ON gp.room_id = gr.id
       WHERE gr.status = 'active'
         AND gr.mode <> 'solo'
         AND gp.disconnected_at IS NULL
       LIMIT 50`,
    );
    return res.rows;
  });

  if (rows.length === 0) {
    return;
  }

  const keys = rows.map((r) => presenceKey(r.room_id, r.participant_id));
  const vals = await client.mget(...keys).catch(() => null);
  if (vals === null) {
    return;
  }

  for (let i = 0; i < rows.length; i += 1) {
    if (vals[i] === null) {
      const target = rows[i];
      if (target !== undefined) {
        await markPlayerDisconnected(pool, redis, {
          roomId: target.room_id,
          participantId: target.participant_id,
          forfeitMs,
          force: true,
        }).catch(() => undefined);
      }
    }
  }
}

/**
 * Executes one leader-locked sweep across Postgres `game_rooms` whose disconnect grace
 * deadline has passed. Safe when multiple sweepers race across API instances.
 */
export async function sweepExpiredGameRooms(
  pool: pg.Pool,
  redis: RedisManager,
  config: GamePresenceConfig,
): Promise<number> {
  await detectExpiredRedisPresence(pool, redis, config.forfeitMs);

  const redisClient = redis.getClient();
  return withSystemDb(pool, async (db) => {
    const lockRes = await db.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_xact_lock(hashtext('tableflow_game_forfeit_sweeper')) AS locked`,
    );
    if (lockRes.rows[0]?.locked !== true) {
      return 0;
    }

    const candidates = await db.query<{
      id: string;
      tenant_id: string;
      venue_id: string;
      game_type: string;
      status: string;
      mode: 'solo' | 'table' | 'cross_table';
      valid_move_count: number;
    }>(
      `SELECT id, tenant_id, venue_id, game_type, status, mode, valid_move_count
       FROM game_rooms
       WHERE status = 'active'
         AND mode <> 'solo'
         AND disconnect_deadline_at IS NOT NULL
         AND disconnect_deadline_at <= NOW()
       ORDER BY disconnect_deadline_at ASC
       LIMIT 50
       FOR UPDATE SKIP LOCKED`,
    );

    let transitionedCount = 0;
    const nowRes = await db.query<{ now_ms: string }>(
      `SELECT (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint::text AS now_ms`,
    );
    const nowMs = Number(nowRes.rows[0]?.now_ms ?? Date.now());

    for (const room of candidates.rows) {
      const playersRes = await db.query<{
        participant_id: string;
        table_id: string;
        score: number;
        disconnected_at: Date | null;
        disconnect_deadline_at: Date | null;
      }>(
        `SELECT participant_id, table_id, score, disconnected_at, disconnect_deadline_at
         FROM game_players
         WHERE room_id = $1
         ORDER BY id ASC
         FOR UPDATE`,
        [room.id],
      );

      const snapshots: PresencePlayerSnapshot[] = playersRes.rows.map((p) => ({
        participantId: p.participant_id,
        tableId: p.table_id,
        score: p.score,
        disconnectedAtMs: p.disconnected_at !== null ? p.disconnected_at.getTime() : null,
        disconnectDeadlineAtMs:
          p.disconnect_deadline_at !== null ? p.disconnect_deadline_at.getTime() : null,
      }));

      const transition = evaluateGameRoomDisconnectTransition({
        mode: room.mode,
        status: room.status,
        players: snapshots,
        nowMs,
      });

      if (transition.action === 'none') {
        continue;
      }

      const nextStatus = transition.action === 'abandon' ? 'abandoned' : 'finished';
      const updRoom = await db.query<{ id: string }>(
        `UPDATE game_rooms
         SET status = $2,
             finish_reason = $3,
             disconnect_deadline_at = NULL,
             updated_at = NOW()
         WHERE id = $1 AND status = 'active'
         RETURNING id`,
        [room.id, nextStatus, transition.finishReason],
      );
      if (updRoom.rows.length === 0) {
        continue;
      }

      const forfeitedSet = new Set(transition.forfeitedParticipantIds);
      for (const player of playersRes.rows) {
        const resultStr =
          transition.action === 'abandon'
            ? 'abandoned'
            : transition.winnerParticipantId === player.participant_id
              ? 'win'
              : forfeitedSet.has(player.participant_id)
                ? 'forfeit'
                : 'loss';
        await db.query(
          `UPDATE game_players
           SET result = $3,
               disconnected_at = NULL,
               disconnect_deadline_at = NULL
           WHERE room_id = $1 AND participant_id = $2`,
          [room.id, player.participant_id, resultStr],
        );
      }

      let pointsAwarded = 0;
      if (transition.action === 'forfeit') {
        const winProfileRes = await db.query<{
          table_id: string;
          guest_profile_id: string | null;
        }>(
          `SELECT s.table_id, sp.guest_profile_id
           FROM session_participants sp
           JOIN table_sessions s ON s.id = sp.session_id
           WHERE sp.id = $1`,
          [transition.winnerParticipantId],
        );
        const winnerRow = winProfileRes.rows[0];
        const forfeitedTableIds = playersRes.rows
          .filter((p) => forfeitedSet.has(p.participant_id))
          .map((p) => p.table_id);

        const loserProfileRes =
          transition.forfeitedParticipantIds.length > 0
            ? await db.query<{ participant_id: string; guest_profile_id: string | null }>(
                `SELECT id AS participant_id, guest_profile_id
                 FROM session_participants
                 WHERE id = ANY($1::uuid[])`,
                [transition.forfeitedParticipantIds],
              )
            : { rows: [] };

        const winProfileId = winnerRow?.guest_profile_id ?? null;
        const loserKeyIds = loserProfileRes.rows.map(
          (r) => r.guest_profile_id ?? r.participant_id,
        );
        const winnerKeyId = winProfileId ?? transition.winnerParticipantId;

        let pairOnCooldown = false;
        if (
          redisClient !== null &&
          redisClient.status === 'ready' &&
          config.pairCooldownSeconds > 0
        ) {
          for (const lk of loserKeyIds) {
            const cKey = buildPairCooldownKey(room.venue_id, winnerKeyId, lk);
            const exists = await redisClient.get(cKey).catch(() => null);
            if (exists !== null) {
              pairOnCooldown = true;
              break;
            }
          }
        }

        if (winProfileId !== null && winnerRow !== undefined) {
          const accRes = await db.query<{ id: string }>(
            `SELECT id FROM loyalty_accounts WHERE guest_profile_id = $1`,
            [winProfileId],
          );
          const accId = accRes.rows[0]?.id;
          if (accId !== undefined) {
            const [capRes, existingRes] = await Promise.all([
              db.query<{ cnt: number }>(
                `SELECT COUNT(*)::int AS cnt FROM loyalty_ledger
                 WHERE account_id = $1
                   AND reason IN ('game_win', 'game_forfeit_win')
                   AND created_at > NOW() - INTERVAL '1 day'`,
                [accId],
              ),
              db.query<{ id: string }>(
                `SELECT id FROM loyalty_ledger
                 WHERE account_id = $1 AND reason = 'game_forfeit_win' AND ref_id = $2
                 LIMIT 1`,
                [accId, room.id],
              ),
            ]);

            const eligibility = evaluateForfeitRewardEligibility({
              mode: room.mode,
              finishReason: 'forfeit',
              validMoveCount: room.valid_move_count,
              minValidMoves: config.minMovesForReward,
              winnerTableId: winnerRow.table_id,
              forfeitedTableIds,
              pairOnCooldown,
              dailyWinsCount: capRes.rows[0]?.cnt ?? 0,
              alreadyGrantedForRoom: existingRes.rows.length > 0,
            });

            if (eligibility.eligible) {
              const led = await db.query<{ id: string }>(
                `INSERT INTO loyalty_ledger (id, tenant_id, account_id, delta, reason, ref_id)
                 VALUES ($1, $2, $3, 30, 'game_forfeit_win', $4)
                 ON CONFLICT (account_id, reason, ref_id) DO NOTHING
                 RETURNING id`,
                [uuidv7(), room.tenant_id, accId, room.id],
              );
              if (led.rows[0] !== undefined) {
                pointsAwarded = 30;
                await db.query(
                  `UPDATE loyalty_accounts
                   SET points_balance = points_balance + 30,
                       lifetime_points = lifetime_points + 30,
                       updated_at = NOW()
                   WHERE id = $1`,
                  [accId],
                );
                if (
                  redisClient !== null &&
                  redisClient.status === 'ready' &&
                  config.pairCooldownSeconds > 0
                ) {
                  for (const lk of loserKeyIds) {
                    const cKey = buildPairCooldownKey(room.venue_id, winnerKeyId, lk);
                    await redisClient
                      .set(cKey, '1', 'EX', config.pairCooldownSeconds)
                      .catch(() => undefined);
                  }
                }
              }
            }
          }
        }
      }

      await db.query(
        `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
         VALUES ($1, $2, $3, $4, 'game.finished', $5::jsonb)`,
        [
          uuidv7(),
          room.tenant_id,
          room.venue_id,
          `game:${room.id}`,
          JSON.stringify({
            roomId: room.id,
            winnerParticipantId: transition.winnerParticipantId,
            reason: transition.finishReason,
            pointsAwarded,
          }),
        ],
      );
      transitionedCount += 1;
    }

    return transitionedCount;
  });
}

export class GamePresenceSweeper {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;

  constructor(
    private readonly pool: pg.Pool,
    private readonly redis: RedisManager,
    private readonly config: GamePresenceConfig,
    private readonly logger: Logger,
  ) {}

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.stopped = false;
    const intervalMs = Math.min(1000, Math.max(150, Math.floor(this.config.forfeitMs / 4)));
    this.timer = setInterval(() => {
      if (!this.stopped) {
        void this.sweepOnce();
      }
    }, intervalMs);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    while (this.running) {
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  async sweepOnce(): Promise<number> {
    if (this.running || this.stopped) {
      return 0;
    }
    this.running = true;
    try {
      return await sweepExpiredGameRooms(this.pool, this.redis, this.config);
    } catch (err) {
      this.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Game forfeit sweep failed',
      );
      return 0;
    } finally {
      this.running = false;
    }
  }
}
