import { io as ioClient, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  parseEnv,
  uuidv7,
  type AuthTokenResponse,
  type EventEnvelope,
  type GameRoomView,
  type GuestLoyaltySummary,
  type SessionResolveResponse,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { sweepExpiredGameRooms } from '../realtime/game-presence.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

async function joinGameRoomSocket(sock: Socket, roomName: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const doJoin = () => {
      sock.emit('room:join', roomName, (ack: { ok: boolean; error?: string }) => {
        if (ack.ok) resolve();
        else reject(new Error(ack.error ?? `Failed to join ${roomName}`));
      });
    };
    if (sock.connected) doJoin();
    else sock.once('connect', doJoin);
  });
}

describe('Phase P9 Cross-Table Game Disconnect Forfeit, 2-Instance Sweep, Restart & Anti-Farming', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);
  const createdTableIds: string[] = [];
  const createdSessionIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdProfileIds: string[] = [];

  async function spawnGuestSession(
    app: BuiltApp,
    managerToken: string,
    prefix: string,
    email: string,
  ): Promise<{
    tableId: string;
    code: string;
    sessionId: string;
    participantId: string;
    guestToken: string;
    venueId: string;
  }> {
    const floors = (
      await app.fastify.inject({
        method: 'GET',
        url: '/v1/admin/floors',
        headers: { authorization: `Bearer ${managerToken}` },
      })
    ).json<{ venueId: string; floors: Array<{ id: string }> }>();

    const code = `${prefix}${uuidv7().slice(-3).toUpperCase()}`;
    const tbl = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/tables',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        venueId: floors.venueId,
        floorId: floors.floors[0]?.id ?? '',
        code,
        label: `Game ${code}`,
      },
    });
    expect(tbl.statusCode).toBe(201);
    const tableId = tbl.json<{ id: string }>().id;
    createdTableIds.push(tableId);

    const rot = await app.fastify.inject({
      method: 'POST',
      url: `/v1/admin/tables/${tableId}/qr/rotate`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const k = new URL(rot.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';

    const scan = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      remoteAddress: `10.77.${Math.floor(Math.random() * 200) + 1}.${Math.floor(Math.random() * 200) + 1}`,
      payload: { venueSlug: 'spiceco', tableCode: code, k, displayName: `Player-${code}` },
    });
    expect(scan.statusCode).toBe(200);
    const s = scan.json<SessionResolveResponse>();
    createdSessionIds.push(s.sessionId);

    const opt = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/loyalty/opt-in',
      headers: { authorization: `Bearer ${s.guestToken}` },
      payload: { email },
    });
    expect(opt.statusCode).toBe(200);

    const pRow = await withSystemDb(adminPool, async (c) => {
      const r = await c.query<{ guest_profile_id: string | null }>(
        `SELECT guest_profile_id FROM session_participants WHERE id = $1`,
        [s.participantId],
      );
      return r.rows[0]?.guest_profile_id ?? null;
    });
    if (pRow !== null) {
      createdProfileIds.push(pRow);
    }

    return {
      tableId,
      code,
      sessionId: s.sessionId,
      participantId: s.participantId ?? '',
      guestToken: s.guestToken ?? '',
      venueId: floors.venueId,
    };
  }

  beforeAll(async () => {
    const setupApp = await buildApp({
      env: parseEnv(ApiEnvSchema, {
        NODE_ENV: 'test',
        DATABASE_URL: runtimeDbUrl,
        ...testRedisConfig(),
        LOG_LEVEL: 'silent',
        JWT_ACCESS_SECRET: 'gf-setup-access-secret-min-32-chars-01',
        JWT_REFRESH_SECRET: 'gf-setup-refresh-secret-min-32-chars-02',
        GUEST_SESSION_SECRET: 'gf-setup-guest-secret-min-32-chars-03',
        QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
        DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      }),
      skipRealtime: true,
    });
    await resetTestRateLimits(setupApp);
    await setupApp.close();
  });

  afterAll(async () => {
    await withSystemDb(adminPool, async (c) => {
      if (createdRoomIds.length > 0) {
        await c.query(`DELETE FROM game_players WHERE room_id = ANY($1::uuid[])`, [createdRoomIds]);
        await c.query(`DELETE FROM game_rooms WHERE id = ANY($1::uuid[])`, [createdRoomIds]);
      }
      if (createdSessionIds.length > 0) {
        await c.query(`DELETE FROM table_sessions WHERE id = ANY($1::uuid[])`, [createdSessionIds]);
      }
      if (createdTableIds.length > 0) {
        await c.query(`DELETE FROM tables WHERE id = ANY($1::uuid[])`, [createdTableIds]);
      }
      if (createdProfileIds.length > 0) {
        await c.query(`UPDATE loyalty_accounts SET points_balance = 0 WHERE guest_profile_id = ANY($1::uuid[])`, [
          createdProfileIds,
        ]);
      }
    });
    await pool.end();
    await adminPool.end();
  });

  it('enforces real 31s wall-clock cross-table forfeit across 2 API instances AND 29s reconnect cancellation', async () => {
    const envObj = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      ...testRedisConfig(),
      LOG_LEVEL: 'silent',
      GAME_FORFEIT_MS: '30000',
      GAME_FORFEIT_MIN_MOVES: '2',
      GAME_FORFEIT_PAIR_COOLDOWN_S: '3600',
      JWT_ACCESS_SECRET: 'gf-30s-access-secret-min-32-chars-001',
      JWT_REFRESH_SECRET: 'gf-30s-refresh-secret-min-32-chars-002',
      GUEST_SESSION_SECRET: 'gf-30s-guest-secret-min-32-chars-003',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });
    const app1 = await buildApp({ env: envObj });
    const app2 = await buildApp({ env: envObj });
    const base1 = await app1.fastify.listen({ port: 0, host: '127.0.0.1' });
    const base2 = await app2.fastify.listen({ port: 0, host: '127.0.0.1' });

    const socketsToClose: Socket[] = [];
    try {
      const mLogin = await app1.fastify.inject({
        method: 'POST',
        url: '/v1/auth/login',
        remoteAddress: '10.77.1.1',
        payload: { email: 'manager@spiceco.local', password: 'TableFlowDevPass123!' },
      });
      const mgrTok = mLogin.json<AuthTokenResponse>().accessToken;
      const suffix = uuidv7().slice(-6);

      const gA1 = await spawnGuestSession(app1, mgrTok, 'FA', `fa-${suffix}@example.com`);
      const gB1 = await spawnGuestSession(app1, mgrTok, 'FB', `fb-${suffix}@example.com`);
      const gA2 = await spawnGuestSession(app1, mgrTok, 'RA', `ra-${suffix}@example.com`);
      const gB2 = await spawnGuestSession(app1, mgrTok, 'RB', `rb-${suffix}@example.com`);

      // Room 1 (forfeit after 31s) & Room 2 (reconnect at 29s -> NO forfeit)
      const rmForfeit = (
        await app1.fastify.inject({
          method: 'POST',
          url: '/v1/guest/games/rooms',
          headers: { authorization: `Bearer ${gA1.guestToken}` },
          payload: { gameType: 'tictactoe', mode: 'cross_table' },
        })
      ).json<GameRoomView>();
      createdRoomIds.push(rmForfeit.id);
      await app1.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${rmForfeit.id}/join`,
        headers: { authorization: `Bearer ${gB1.guestToken}` },
      });

      const rmReconnect = (
        await app1.fastify.inject({
          method: 'POST',
          url: '/v1/guest/games/rooms',
          headers: { authorization: `Bearer ${gA2.guestToken}` },
          payload: { gameType: 'tictactoe', mode: 'cross_table' },
        })
      ).json<GameRoomView>();
      createdRoomIds.push(rmReconnect.id);
      await app1.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${rmReconnect.id}/join`,
        headers: { authorization: `Bearer ${gB2.guestToken}` },
      });

      // Play 2 valid moves on Room 1 so anti-farming minMoves=2 is satisfied
      await app1.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${rmForfeit.id}/move`,
        headers: { authorization: `Bearer ${gA1.guestToken}` },
        payload: { move: { cell: 0 } },
      });
      await app1.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${rmForfeit.id}/move`,
        headers: { authorization: `Bearer ${gB1.guestToken}` },
        payload: { move: { cell: 4 } },
      });

      // Connect A sockets to Instance 1 and B sockets to Instance 2 cleanly
      const sockA1 = ioClient(base1, { auth: { guestToken: gA1.guestToken }, transports: ['websocket'], forceNew: true });
      const sockB1 = ioClient(base2, { auth: { guestToken: gB1.guestToken }, transports: ['websocket'], forceNew: true });
      const sockA2 = ioClient(base1, { auth: { guestToken: gA2.guestToken }, transports: ['websocket'], forceNew: true });
      const sockB2 = ioClient(base2, { auth: { guestToken: gB2.guestToken }, transports: ['websocket'], forceNew: true });
      socketsToClose.push(sockA1, sockB1, sockA2, sockB2);

      await Promise.all([
        joinGameRoomSocket(sockA1, `game:${rmForfeit.id}`),
        joinGameRoomSocket(sockB1, `game:${rmForfeit.id}`),
        joinGameRoomSocket(sockA2, `game:${rmReconnect.id}`),
        joinGameRoomSocket(sockB2, `game:${rmReconnect.id}`),
      ]);

      const b1Events: EventEnvelope[] = [];
      sockB1.on('event', (ev: EventEnvelope) => b1Events.push(ev));

      // Keep B1 and B2 alive via periodic heartbeat every 4s
      const hb = setInterval(() => {
        sockB1.emit('game:heartbeat', { roomId: rmForfeit.id });
        sockB2.emit('game:heartbeat', { roomId: rmReconnect.id });
      }, 4000);

      try {
        // Disconnect both A1 and A2 on Instance 1 at t = 0
        const tDisconnect = Date.now();
        sockA1.disconnect();
        sockA2.disconnect();

        // Wait up to 4s for opponent B1 on Instance 2 to see player_disconnected event + deadline
        await new Promise<void>((resolve, reject) => {
          const check = setInterval(() => {
            if (b1Events.some((e) => e.type === 'game.state' && e.payload['event'] === 'player_disconnected')) {
              clearInterval(check);
              resolve();
            }
          }, 100);
          setTimeout(() => {
            clearInterval(check);
            reject(new Error('Opponent on Instance 2 never received player_disconnected event'));
          }, 5000);
        });

        // At 28.8s: neither room is forfeited yet; A2 reconnects at ~29s cleanly
        await new Promise((r) => setTimeout(r, Math.max(100, 28_800 - (Date.now() - tDisconnect))));
        const midRm1 = (
          await app2.fastify.inject({
            method: 'GET',
            url: `/v1/guest/games/${rmForfeit.id}`,
            headers: { authorization: `Bearer ${gB1.guestToken}` },
          })
        ).json<GameRoomView>();
        expect(midRm1.status).toBe('active');

        const sockA2Back = ioClient(base1, {
          auth: { guestToken: gA2.guestToken },
          transports: ['websocket'],
          forceNew: true,
        });
        socketsToClose.push(sockA2Back);
        await joinGameRoomSocket(sockA2Back, `game:${rmReconnect.id}`);
        sockA2Back.emit('game:heartbeat', { roomId: rmReconnect.id });

        // Wait until real >= 31.3s wall clock elapsed since tDisconnect
        await new Promise((r) => setTimeout(r, Math.max(100, 31_300 - (Date.now() - tDisconnect))));

        // Room 1 forfeited on Instance 2 via WS outbox with reason='forfeit' & 30 pts!
        const finishedEv = b1Events.find((e) => e.type === 'game.finished');
        expect(finishedEv).toBeDefined();
        expect(finishedEv?.payload['reason']).toBe('forfeit');
        expect(finishedEv?.payload['winnerParticipantId']).toBe(gB1.participantId);

        const finalRm1 = (
          await app2.fastify.inject({
            method: 'GET',
            url: `/v1/guest/games/${rmForfeit.id}`,
            headers: { authorization: `Bearer ${gB1.guestToken}` },
          })
        ).json<GameRoomView>();
        expect(finalRm1.status).toBe('finished');
        expect(finalRm1.finishReason).toBe('forfeit');

        const b1Wallet = (
          await app2.fastify.inject({
            method: 'GET',
            url: '/v1/guest/rewards',
            headers: { authorization: `Bearer ${gB1.guestToken}` },
          })
        ).json<GuestLoyaltySummary>();
        expect(b1Wallet.pointsBalance).toBe(130); // 100 opt-in + 30 forfeit win

        // Room 2 reconnected at 29s -> NOT forfeited at 31.3s!
        const finalRm2 = (
          await app1.fastify.inject({
            method: 'GET',
            url: `/v1/guest/games/${rmReconnect.id}`,
            headers: { authorization: `Bearer ${gA2.guestToken}` },
          })
        ).json<GameRoomView>();
        expect(finalRm2.status).toBe('active');
        expect(finalRm2.finishReason ?? null).toBeNull();
      } finally {
        clearInterval(hb);
      }
    } finally {
      for (const s of socketsToClose) s.disconnect();
      await app2.close();
      await app1.close();
    }
  }, 60_000);

  it('survives API restart mid-countdown, dedupes two racing sweepers, abandons when both offline, never forfeits solo, & enforces anti-farming', async () => {
    const fastEnv = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      ...testRedisConfig(),
      LOG_LEVEL: 'silent',
      GAME_FORFEIT_MS: '800',
      GAME_FORFEIT_MIN_MOVES: '2',
      GAME_FORFEIT_PAIR_COOLDOWN_S: '3600',
      JWT_ACCESS_SECRET: 'gf-fast-access-secret-min-32-chars-01',
      JWT_REFRESH_SECRET: 'gf-fast-refresh-secret-min-32-chars-02',
      GUEST_SESSION_SECRET: 'gf-fast-guest-secret-min-32-chars-03',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });

    let app1 = await buildApp({ env: fastEnv });
    const app2 = await buildApp({ env: fastEnv });
    const base1 = await app1.fastify.listen({ port: 0, host: '127.0.0.1' });
    const base2 = await app2.fastify.listen({ port: 0, host: '127.0.0.1' });

    const socketsToClose: Socket[] = [];
    try {
      const mLogin = await app1.fastify.inject({
        method: 'POST',
        url: '/v1/auth/login',
        remoteAddress: '10.77.2.1',
        payload: { email: 'manager@spiceco.local', password: 'TableFlowDevPass123!' },
      });
      const mgrTok = mLogin.json<AuthTokenResponse>().accessToken;
      const suffix = uuidv7().slice(-6);

      const gA = await spawnGuestSession(app1, mgrTok, 'GA', `ga-${suffix}@example.com`);
      const gB = await spawnGuestSession(app1, mgrTok, 'GB', `gb-${suffix}@example.com`);

      // 1. Restart mid-countdown + <2 moves anti-farming (0 pts) + two-sweeper race
      const rmRestart = (
        await app1.fastify.inject({
          method: 'POST',
          url: '/v1/guest/games/rooms',
          headers: { authorization: `Bearer ${gA.guestToken}` },
          payload: { gameType: 'tictactoe', mode: 'cross_table' },
        })
      ).json<GameRoomView>();
      createdRoomIds.push(rmRestart.id);
      await app1.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${rmRestart.id}/join`,
        headers: { authorization: `Bearer ${gB.guestToken}` },
      });

      const sA = ioClient(base1, { auth: { guestToken: gA.guestToken }, transports: ['websocket'], forceNew: true });
      const sB = ioClient(base2, { auth: { guestToken: gB.guestToken }, transports: ['websocket'], forceNew: true });
      socketsToClose.push(sA, sB);
      await Promise.all([
        joinGameRoomSocket(sA, `game:${rmRestart.id}`),
        joinGameRoomSocket(sB, `game:${rmRestart.id}`),
      ]);

      // Disconnect A on Instance 1, keep B alive, then RESTART Instance 1 mid-countdown!
      sA.disconnect();
      await new Promise((r) => setTimeout(r, 150));
      await app1.close();
      app1 = await buildApp({ env: fastEnv });

      sB.emit('game:heartbeat', { roomId: rmRestart.id });
      await new Promise((r) => setTimeout(r, 850));

      // Two sweepers race simultaneously -> exact once forfeit transition (sum <= 1)
      const sweepConfig = {
        forfeitMs: 800,
        minMovesForReward: 2,
        pairCooldownSeconds: 3600,
      };
      const [c1, c2] = await Promise.all([
        sweepExpiredGameRooms(app1.pool, app1.redis, sweepConfig),
        sweepExpiredGameRooms(app2.pool, app2.redis, sweepConfig),
      ]);
      expect(c1 + c2).toBeLessThanOrEqual(1);

      const restartedRoom = (
        await app2.fastify.inject({
          method: 'GET',
          url: `/v1/guest/games/${rmRestart.id}`,
          headers: { authorization: `Bearer ${gB.guestToken}` },
        })
      ).json<GameRoomView>();
      expect(restartedRoom.status).toBe('finished');
      expect(restartedRoom.finishReason).toBe('forfeit');

      // Anti-farming: 0 valid moves (<2) -> 0 pts awarded!
      const bWallet1 = (
        await app2.fastify.inject({
          method: 'GET',
          url: '/v1/guest/rewards',
          headers: { authorization: `Bearer ${gB.guestToken}` },
        })
      ).json<GuestLoyaltySummary>();
      expect(bWallet1.pointsBalance).toBe(100);

      // 2. Pair cooldown check: play 2 moves -> forfeit A (B earns +30), then immediate 2nd room -> B earns 0!
      const rmCooldown1 = (
        await app2.fastify.inject({
          method: 'POST',
          url: '/v1/guest/games/rooms',
          headers: { authorization: `Bearer ${gA.guestToken}` },
          payload: { gameType: 'tictactoe', mode: 'cross_table' },
        })
      ).json<GameRoomView>();
      createdRoomIds.push(rmCooldown1.id);
      await app2.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${rmCooldown1.id}/join`,
        headers: { authorization: `Bearer ${gB.guestToken}` },
      });
      await app2.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${rmCooldown1.id}/move`,
        headers: { authorization: `Bearer ${gA.guestToken}` },
        payload: { move: { cell: 0 } },
      });
      await app2.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${rmCooldown1.id}/move`,
        headers: { authorization: `Bearer ${gB.guestToken}` },
        payload: { move: { cell: 4 } },
      });
      const sc1B = ioClient(base2, { auth: { guestToken: gB.guestToken }, transports: ['websocket'], forceNew: true });
      const sc1A = ioClient(base2, { auth: { guestToken: gA.guestToken }, transports: ['websocket'], forceNew: true });
      socketsToClose.push(sc1A, sc1B);
      await Promise.all([
        joinGameRoomSocket(sc1A, `game:${rmCooldown1.id}`),
        joinGameRoomSocket(sc1B, `game:${rmCooldown1.id}`),
      ]);
      sc1A.disconnect();
      await new Promise((r) => setTimeout(r, 500));
      sc1B.emit('game:heartbeat', { roomId: rmCooldown1.id });
      await new Promise((r) => setTimeout(r, 700));
      await app2.gameSweeper.sweepOnce();

      const bWallet2 = (
        await app2.fastify.inject({
          method: 'GET',
          url: '/v1/guest/rewards',
          headers: { authorization: `Bearer ${gB.guestToken}` },
        })
      ).json<GuestLoyaltySummary>();
      expect(bWallet2.pointsBalance).toBe(130);

      // Immediate 2nd forfeit between same pair -> 0 extra points due to pair cooldown!
      const rmCooldown2 = (
        await app2.fastify.inject({
          method: 'POST',
          url: '/v1/guest/games/rooms',
          headers: { authorization: `Bearer ${gA.guestToken}` },
          payload: { gameType: 'tictactoe', mode: 'cross_table' },
        })
      ).json<GameRoomView>();
      createdRoomIds.push(rmCooldown2.id);
      await app2.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${rmCooldown2.id}/join`,
        headers: { authorization: `Bearer ${gB.guestToken}` },
      });
      await app2.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${rmCooldown2.id}/move`,
        headers: { authorization: `Bearer ${gA.guestToken}` },
        payload: { move: { cell: 0 } },
      });
      await app2.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${rmCooldown2.id}/move`,
        headers: { authorization: `Bearer ${gB.guestToken}` },
        payload: { move: { cell: 4 } },
      });
      const sc2A = ioClient(base2, { auth: { guestToken: gA.guestToken }, transports: ['websocket'], forceNew: true });
      const sc2B = ioClient(base2, { auth: { guestToken: gB.guestToken }, transports: ['websocket'], forceNew: true });
      socketsToClose.push(sc2A, sc2B);
      await Promise.all([
        joinGameRoomSocket(sc2A, `game:${rmCooldown2.id}`),
        joinGameRoomSocket(sc2B, `game:${rmCooldown2.id}`),
      ]);
      sc2A.disconnect();
      await new Promise((r) => setTimeout(r, 500));
      sc2B.emit('game:heartbeat', { roomId: rmCooldown2.id });
      await new Promise((r) => setTimeout(r, 700));
      await app2.gameSweeper.sweepOnce();

      const bWallet3 = (
        await app2.fastify.inject({
          method: 'GET',
          url: '/v1/guest/rewards',
          headers: { authorization: `Bearer ${gB.guestToken}` },
        })
      ).json<GuestLoyaltySummary>();
      expect(bWallet3.pointsBalance).toBe(130); // pair cooldown prevented repeat points!

      // 3. Both players disconnect -> abandoned, no rewards
      const rmAbandoned = (
        await app2.fastify.inject({
          method: 'POST',
          url: '/v1/guest/games/rooms',
          headers: { authorization: `Bearer ${gA.guestToken}` },
          payload: { gameType: 'tictactoe', mode: 'cross_table' },
        })
      ).json<GameRoomView>();
      createdRoomIds.push(rmAbandoned.id);
      await app2.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${rmAbandoned.id}/join`,
        headers: { authorization: `Bearer ${gB.guestToken}` },
      });
      const sa1 = ioClient(base2, { auth: { guestToken: gA.guestToken }, transports: ['websocket'], forceNew: true });
      const sb1 = ioClient(base2, { auth: { guestToken: gB.guestToken }, transports: ['websocket'], forceNew: true });
      socketsToClose.push(sa1, sb1);
      await Promise.all([
        joinGameRoomSocket(sa1, `game:${rmAbandoned.id}`),
        joinGameRoomSocket(sb1, `game:${rmAbandoned.id}`),
      ]);
      sa1.disconnect();
      sb1.disconnect();
      await new Promise((r) => setTimeout(r, 1100));
      await app2.gameSweeper.sweepOnce();

      const abandonedView = (
        await app2.fastify.inject({
          method: 'GET',
          url: `/v1/guest/games/${rmAbandoned.id}`,
          headers: { authorization: `Bearer ${gA.guestToken}` },
        })
      ).json<GameRoomView>();
      expect(abandonedView.status).toBe('abandoned');
      expect(abandonedView.finishReason).toBe('abandoned');

      // 4. Solo room NEVER forfeits even after 1.1s without heartbeats
      const rmSolo = (
        await app2.fastify.inject({
          method: 'POST',
          url: '/v1/guest/games/rooms',
          headers: { authorization: `Bearer ${gA.guestToken}` },
          payload: { gameType: 'tictactoe', mode: 'solo' },
        })
      ).json<GameRoomView>();
      createdRoomIds.push(rmSolo.id);
      await new Promise((r) => setTimeout(r, 1100));
      await app2.gameSweeper.sweepOnce();
      const soloView = (
        await app2.fastify.inject({
          method: 'GET',
          url: `/v1/guest/games/${rmSolo.id}`,
          headers: { authorization: `Bearer ${gA.guestToken}` },
        })
      ).json<GameRoomView>();
      expect(soloView.status).toBe('active');
    } finally {
      for (const s of socketsToClose) s.disconnect();
      await app2.close();
      await app1.close();
    }
  }, 30_000);
});
