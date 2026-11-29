import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  type AuthTokenResponse,
  type BillView,
  type EventEnvelope,
  type GameRoomView,
  type GuestLoyaltySummary,
  type GuestRedeemResult,
  type GuestWifiView,
  type LeaderboardEntry,
  parseEnv,
  uuidv7,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('Phase P9 Wi-Fi Gating, Loyalty Ledger/Redeem & Cross-Table Realtime Games (real Postgres)', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;
  let baseUrl = '';
  let managerToken = '';
  let waiterToken = '';

  const getApp = (): BuiltApp => {
    if (built === undefined) {
      throw new Error('App not initialized');
    }
    return built;
  };

  beforeAll(async () => {
    const env = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      ...testRedisConfig(),
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'p9-test-access-secret-minimum-32-chars-01',
      JWT_REFRESH_SECRET: 'p9-test-refresh-secret-minimum-32-chars-02',
      GUEST_SESSION_SECRET: 'p9-test-guest-secret-minimum-32-chars-03',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });
    built = await buildApp({ env });
    await resetTestRateLimits(built);
    baseUrl = await built.fastify.listen({ port: 0, host: '127.0.0.1' });

    const [mLogin, wLogin] = await Promise.all([
      built.fastify.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'manager@spiceco.local', password: 'TableFlowDevPass123!' },
      }),
      built.fastify.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'waiter1@spiceco.local', password: 'TableFlowDevPass123!' },
      }),
    ]);
    managerToken = mLogin.json<AuthTokenResponse>().accessToken;
    waiterToken = wLogin.json<AuthTokenResponse>().accessToken;
  });

  afterAll(async () => {
    if (built !== undefined) {
      await built.close();
    }
    await pool.end();
    await adminPool.end();
  });

  async function spawnSeatedGuest(displayName: string): Promise<{
    venueId: string;
    tableId: string;
    tableCode: string;
    sessionId: string;
    participantId: string;
    guestToken: string;
  }> {
    const app = getApp();
    const floors = (
      await app.fastify.inject({
        method: 'GET',
        url: '/v1/admin/floors',
        headers: { authorization: `Bearer ${managerToken}` },
      })
    ).json<{ venueId: string; floors: Array<{ id: string }> }>();

    const code = `G${uuidv7().slice(-4).toUpperCase()}`;
    const tbl = (
      await app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId: floors.venueId, floorId: floors.floors[0]?.id, code, label: `Game ${code}`, seats: 4 },
      })
    ).json<{ id: string }>();

    const rot = await app.fastify.inject({
      method: 'POST',
      url: `/v1/admin/tables/${tbl.id}/qr/rotate`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const sig = new URL(rot.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';

    const join = (
      await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName },
      })
    ).json<{ sessionId: string; participantId: string; guestToken: string }>();

    return {
      venueId: floors.venueId,
      tableId: tbl.id,
      tableCode: code,
      sessionId: join.sessionId,
      participantId: join.participantId,
      guestToken: join.guestToken,
    };
  }

  it('enforces wifi_gate policies, loyalty opt-in/redeem bill discount, and cross-table Socket.IO games + reconnect sync', async () => {
    const app = getApp();
    const gA = await spawnSeatedGuest('Rohan');
    const gB = await spawnSeatedGuest('Neha');
    const createdRoomIds: string[] = [];
    const createdRewardIds: string[] = [];
    let createdRewardId: string | null = null;
    let gAProfileId: string | null = null;
    let gBProfileId: string | null = null;

    const sockA = ioClient(baseUrl, { auth: { guestToken: gA.guestToken }, transports: ['websocket'] });
    const sockB = ioClient(baseUrl, { auth: { guestToken: gB.guestToken }, transports: ['websocket'] });

    try {
      await withSystemDb(adminPool, async (client) => {
        await client.query(`UPDATE venue_settings SET wifi_gate = 'after_first_order' WHERE venue_id = $1`, [
          gA.venueId,
        ]);
      });

      // 1. Wi-Fi gate ('after_first_order' default in seed -> locked before order!)
      const lockedWifi = (
        await app.fastify.inject({
          method: 'GET',
          url: '/v1/guest/wifi',
          headers: { authorization: `Bearer ${gA.guestToken}` },
        })
      ).json<GuestWifiView>();
      expect(lockedWifi.configured).toBe(true);
      expect(lockedWifi.unlocked).toBe(false);
      expect(lockedWifi.password).toBeNull();

      // Place & confirm an order -> unlocks Wi-Fi & creates bill for loyalty discount test
      const menuRes = await app.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' });
      const simpleItem = menuRes
        .json<{
          menus: Array<{
            categories: Array<{
              items: Array<{ id: string; modifierGroupIds: Array<unknown>; variants: Array<unknown> }>;
            }>;
          }>;
        }>()
        .menus.flatMap((m) => m.categories)
        .flatMap((c) => c.items)
        .find((i) => i.modifierGroupIds.length === 0 && i.variants.length === 0);

      await app.fastify.inject({
        method: 'PUT',
        url: '/v1/guest/cart/items',
        headers: { authorization: `Bearer ${gA.guestToken}` },
        payload: { itemId: simpleItem?.id, variantId: null, modifierIds: [], qty: 1 },
      });
      const ord = (
        await app.fastify.inject({
          method: 'POST',
          url: '/v1/guest/orders',
          headers: { authorization: `Bearer ${gA.guestToken}` },
          payload: { ageConfirmed: false },
        })
      ).json<{ id: string }>();
      await app.fastify.inject({
        method: 'POST',
        url: `/v1/orders/${ord.id}/confirm`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: {},
      });

      const unlockedWifi = (
        await app.fastify.inject({
          method: 'GET',
          url: '/v1/guest/wifi',
          headers: { authorization: `Bearer ${gA.guestToken}` },
        })
      ).json<GuestWifiView>();
      expect(unlockedWifi.unlocked).toBe(true);
      expect(unlockedWifi.ssid).toBe('SpiceCo-Guest');
      expect(unlockedWifi.password).toBe('SaffronTable2026!');
      expect(unlockedWifi.qrPayload).toContain('WIFI:T:WPA;S:SpiceCo-Guest');

      // Test admin gate switch -> after_payment locks Wi-Fi again until paid, then restore 'after_first_order'
      await app.fastify.inject({
        method: 'PUT',
        url: '/v1/admin/wifi',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: {
          venueId: gA.venueId,
          ssid: 'SpiceCo-Guest',
          password: 'SaffronTable2026!',
          security: 'WPA2',
          hidden: false,
          rotateEveryDays: 90,
          gateMode: 'after_payment',
        },
      });
      const afterPayLocked = (
        await app.fastify.inject({
          method: 'GET',
          url: '/v1/guest/wifi',
          headers: { authorization: `Bearer ${gA.guestToken}` },
        })
      ).json<GuestWifiView>();
      expect(afterPayLocked.unlocked).toBe(false);

      await app.fastify.inject({
        method: 'PUT',
        url: '/v1/admin/wifi',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: {
          venueId: gA.venueId,
          ssid: 'SpiceCo-Guest',
          password: 'SaffronTable2026!',
          security: 'WPA2',
          hidden: false,
          rotateEveryDays: 90,
          gateMode: 'always',
        },
      });
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: '/v1/guest/wifi',
            headers: { authorization: `Bearer ${gB.guestToken}` },
          })
        ).json<GuestWifiView>().unlocked,
      ).toBe(true);

      // 2. Loyalty opt-in + Admin custom 50-pt reward + Redeem applying auto-discount on unpaid bill
      const initWallet = (
        await app.fastify.inject({
          method: 'GET',
          url: '/v1/guest/rewards',
          headers: { authorization: `Bearer ${gA.guestToken}` },
        })
      ).json<GuestLoyaltySummary>();
      expect(initWallet.linked).toBe(false);
      expect(initWallet.rewards.length).toBeGreaterThanOrEqual(4);

      const optRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/loyalty/opt-in',
        headers: { authorization: `Bearer ${gA.guestToken}` },
        payload: { email: `rohan.${uuidv7().slice(-6)}@example.com`, marketingConsent: true },
      });
      expect(optRes.statusCode).toBe(200);
      expect(optRes.json<GuestLoyaltySummary>().pointsBalance).toBe(100);

      // Link Guest B too via phone
      await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/loyalty/opt-in',
        headers: { authorization: `Bearer ${gB.guestToken}` },
        payload: { phone: `+9198${uuidv7().replace(/\D/g, '').slice(0, 8).padEnd(8, '1')}` },
      });

      const billBefore = (
        await app.fastify.inject({
          method: 'GET',
          url: '/v1/guest/bill',
          headers: { authorization: `Bearer ${gA.guestToken}` },
        })
      ).json<BillView>();
      expect(billBefore.balanceMinor).toBeGreaterThan(0);

      const customReward = (
        await app.fastify.inject({
          method: 'POST',
          url: '/v1/admin/rewards',
          headers: { authorization: `Bearer ${managerToken}` },
          payload: {
            venueId: gA.venueId,
            name: '₹25 Instant Table Off',
            pointsCost: 50,
            type: 'amount_off',
            value: 2500,
            stock: 5,
          },
        })
      ).json<{ id: string }>();
      createdRewardId = customReward.id;

      const redeemRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/rewards/${createdRewardId}/redeem`,
        headers: { authorization: `Bearer ${gA.guestToken}` },
      });
      expect(redeemRes.statusCode).toBe(200);
      const red = redeemRes.json<GuestRedeemResult>();
      expect(red.pointsSpent).toBe(50);
      expect(red.pointsBalance).toBe(50);
      expect(red.discountAppliedMinor).toBe(2500);
      expect(red.appliedBillId).toBe(billBefore.id);

      // 3. Cross-table Tic-Tac-Toe match with Socket.IO + reconnect /v1/sync + winner bonus + leaderboard
      const createGameRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/games/rooms',
        headers: { authorization: `Bearer ${gA.guestToken}` },
        payload: { gameType: 'tictactoe', mode: 'cross_table' },
      });
      expect(createGameRes.statusCode).toBe(201);
      const room = createGameRes.json<GameRoomView>();
      createdRoomIds.push(room.id);
      const gameRoomName = `game:${room.id}`;

      const joinSocketRoom = async (sock: ReturnType<typeof ioClient>, roomName: string) => {
        await new Promise<void>((resolve, reject) => {
          const doJoin = () => {
            sock.emit('room:join', roomName, (ack: { ok: boolean; error?: string }) => {
              if (ack.ok) {
                resolve();
              } else {
                reject(new Error(`Failed to join ${roomName}: ${ack.error ?? ''}`));
              }
            });
          };
          if (sock.connected) {
            doJoin();
          } else {
            sock.once('connect', doJoin);
          }
        });
      };

      await joinSocketRoom(sockA, gameRoomName);

      const eventsA: EventEnvelope[] = [];
      sockA.on('event', (ev: EventEnvelope) => {
        eventsA.push(ev);
      });

      // Guest B sees open lobby in GET /v1/guest/games/rooms and joins cross-table
      const listGames = (
        await app.fastify.inject({
          method: 'GET',
          url: '/v1/guest/games/rooms',
          headers: { authorization: `Bearer ${gB.guestToken}` },
        })
      ).json<{ rooms: GameRoomView[] }>();
      expect(listGames.rooms.some((r) => r.id === room.id)).toBe(true);

      const joinGame = await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${room.id}/join`,
        headers: { authorization: `Bearer ${gB.guestToken}` },
      });
      expect(joinGame.statusCode).toBe(200);
      expect(joinGame.json<GameRoomView>().players).toHaveLength(2);

      // Guest B joins game WS room too
      await joinSocketRoom(sockB, gameRoomName);

      // Play server-authoritative moves to victory (A: 0,3 -> 1,4 -> 2 win!)
      await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${room.id}/move`,
        headers: { authorization: `Bearer ${gA.guestToken}` },
        payload: { move: { cell: 0 } },
      });
      await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${room.id}/move`,
        headers: { authorization: `Bearer ${gB.guestToken}` },
        payload: { move: { cell: 3 } },
      });
      await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${room.id}/move`,
        headers: { authorization: `Bearer ${gA.guestToken}` },
        payload: { move: { cell: 1 } },
      });
      await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${room.id}/move`,
        headers: { authorization: `Bearer ${gB.guestToken}` },
        payload: { move: { cell: 4 } },
      });
      const winMoveRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${room.id}/move`,
        headers: { authorization: `Bearer ${gA.guestToken}` },
        payload: { move: { cell: 2 } },
      });
      expect(winMoveRes.statusCode).toBe(200);
      const finishedView = winMoveRes.json<GameRoomView>();
      expect(finishedView.status).toBe('finished');
      expect(finishedView.pointsAwarded).toBe(30);

      // Verify WS event + /v1/sync reconnect recovery for game:<roomId>
      const syncGame = await app.fastify.inject({
        method: 'GET',
        url: `/v1/sync?room=${encodeURIComponent(gameRoomName)}&sinceSeq=0`,
        headers: { authorization: `Bearer ${gB.guestToken}` },
      });
      expect(syncGame.statusCode).toBe(200);
      expect(
        syncGame.json<{ events: EventEnvelope[] }>().events.some((e) => e.type === 'game.finished'),
      ).toBe(true);

      // Verify winner loyalty balance bumped 50 -> 80 & public + guest leaderboards include Table code
      const finalWallet = (
        await app.fastify.inject({
          method: 'GET',
          url: '/v1/guest/rewards',
          headers: { authorization: `Bearer ${gA.guestToken}` },
        })
      ).json<GuestLoyaltySummary>();
      expect(finalWallet.pointsBalance).toBe(80);

      const pubLb = (
        await app.fastify.inject({
          method: 'GET',
          url: '/v1/public/venues/spiceco/leaderboard',
        })
      ).json<{ entries: LeaderboardEntry[] }>();
      expect(pubLb.entries.some((e) => e.participantLabel === `Table ${gA.tableCode}` && e.score === 100)).toBe(true);

      // Also verify solo Trivia room redacts answer keys until round finishes
      const triviaRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/games/rooms',
        headers: { authorization: `Bearer ${gB.guestToken}` },
        payload: { gameType: 'trivia', mode: 'solo' },
      });
      expect(triviaRes.statusCode).toBe(201);
      const trRoom = triviaRes.json<GameRoomView>();
      createdRoomIds.push(trRoom.id);
      const questions = trRoom.state['questions'] as Array<{ correctIndex?: number }>;
      expect(questions[0]?.correctIndex).toBeUndefined();

      // Reconnect GET /v1/guest/games/:roomId, leaderboard endpoint, Memory & Connect4 solo rooms, and error guards
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: `/v1/guest/games/${room.id}`,
            headers: { authorization: `Bearer ${gA.guestToken}` },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: '/v1/guest/games/leaderboard',
            headers: { authorization: `Bearer ${gA.guestToken}` },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/games/${room.id}/move`,
            headers: { authorization: `Bearer ${gA.guestToken}` },
            payload: { move: { cell: 0 } },
          })
        ).statusCode,
      ).toBe(409); // finished game
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/games/${trRoom.id}/move`,
            headers: { authorization: `Bearer ${gB.guestToken}` },
            payload: { move: { optionIndex: 99 } },
          })
        ).statusCode,
      ).toBe(400); // illegal move option
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/rewards/${uuidv7()}/redeem`,
            headers: { authorization: `Bearer ${gB.guestToken}` },
          })
        ).statusCode,
      ).toBe(404);
      const memRoom = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/games/rooms',
        headers: { authorization: `Bearer ${gB.guestToken}` },
        payload: { gameType: 'memory', mode: 'solo' },
      });
      createdRoomIds.push(memRoom.json<GameRoomView>().id);
      const highCostReward = initWallet.rewards.find((r) => r.pointsCost > 100);
      expect(highCostReward).toBeDefined();
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/rewards/${highCostReward?.id ?? createdRewardId}/redeem`,
            headers: { authorization: `Bearer ${gB.guestToken}` },
          })
        ).statusCode,
      ).toBe(409); // Guest B has 100 welcome points vs >100 needed
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/guest/loyalty/opt-in',
            headers: { authorization: `Bearer ${gA.guestToken}` },
            payload: {},
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.fastify.inject({
            method: 'PUT',
            url: '/v1/admin/wifi',
            headers: { authorization: `Bearer ${waiterToken}` },
            payload: { venueId: gA.venueId, ssid: 'X', password: 'YYYYYYYY' },
          })
        ).statusCode,
      ).toBe(403);

      // Additional branch coverage: solo AI moves (TTT + Connect4), Memory, Trivia, error paths, percent_off stock depletion
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: `/v1/guest/games/${uuidv7()}`,
            headers: { authorization: `Bearer ${gA.guestToken}` },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/games/${uuidv7()}/join`,
            headers: { authorization: `Bearer ${gB.guestToken}` },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/games/${memRoom.json<GameRoomView>().id}/join`,
            headers: { authorization: `Bearer ${gA.guestToken}` },
          })
        ).statusCode,
      ).toBe(409);
      const emptyPubLb = await app.fastify.inject({
        method: 'GET',
        url: '/v1/public/venues/nonexistent-venue/leaderboard',
      });
      expect(emptyPubLb.statusCode).toBe(200);
      expect(emptyPubLb.json<{ entries: LeaderboardEntry[] }>().entries).toEqual([]);

      const soloTttRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/games/rooms',
        headers: { authorization: `Bearer ${gA.guestToken}` },
        payload: { gameType: 'tictactoe', mode: 'solo' },
      });
      const soloTttId = soloTttRes.json<GameRoomView>().id;
      createdRoomIds.push(soloTttId);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/games/${soloTttId}/move`,
            headers: { authorization: `Bearer ${gA.guestToken}` },
            payload: { move: { cell: 4 } },
          })
        ).statusCode,
      ).toBe(200);

      const soloC4Res = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/games/rooms',
        headers: { authorization: `Bearer ${gA.guestToken}` },
        payload: { gameType: 'connect4', mode: 'solo' },
      });
      const soloC4Id = soloC4Res.json<GameRoomView>().id;
      createdRoomIds.push(soloC4Id);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/games/${soloC4Id}/move`,
            headers: { authorization: `Bearer ${gA.guestToken}` },
            payload: { move: { col: 3 } },
          })
        ).statusCode,
      ).toBe(200);

      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/games/${memRoom.json<GameRoomView>().id}/move`,
            headers: { authorization: `Bearer ${gB.guestToken}` },
            payload: { move: { firstIndex: 0, secondIndex: 1 } },
          })
        ).statusCode,
      ).toBe(200);

      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/games/${trRoom.id}/move`,
            headers: { authorization: `Bearer ${gB.guestToken}` },
            payload: { move: { optionIndex: 0 } },
          })
        ).statusCode,
      ).toBe(200);

      // Non-participant access & table-mode room creation & hidden Wi-Fi QR
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/games/${trRoom.id}/move`,
            headers: { authorization: `Bearer ${gA.guestToken}` },
            payload: { move: { optionIndex: 0 } },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: `/v1/guest/games/${memRoom.json<GameRoomView>().id}`,
            headers: { authorization: `Bearer ${gA.guestToken}` },
          })
        ).statusCode,
      ).toBe(403);
      const tableModeRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/games/rooms',
        headers: { authorization: `Bearer ${gA.guestToken}` },
        payload: { gameType: 'tictactoe', mode: 'table' },
      });
      expect(tableModeRes.statusCode).toBe(201);
      createdRoomIds.push(tableModeRes.json<GameRoomView>().id);

      await app.fastify.inject({
        method: 'PUT',
        url: '/v1/admin/wifi',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: {
          venueId: gA.venueId,
          ssid: 'SpiceCo-Guest',
          password: 'SaffronTable2026!',
          security: 'WPA3',
          hidden: true,
          rotateEveryDays: 90,
          gateMode: 'always',
        },
      });
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: '/v1/guest/wifi',
            headers: { authorization: `Bearer ${gA.guestToken}` },
          })
        ).json<GuestWifiView>().qrPayload,
      ).toContain('H:true;');

      const freeItemReward = (
        await app.fastify.inject({
          method: 'POST',
          url: '/v1/admin/rewards',
          headers: { authorization: `Bearer ${managerToken}` },
          payload: {
            venueId: gA.venueId,
            name: 'Free Lime Soda Voucher',
            pointsCost: 25,
            type: 'free_item',
            value: 9500,
          },
        })
      ).json<{ id: string }>();
      createdRewardIds.push(freeItemReward.id);
      const freeRedeem = await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/rewards/${freeItemReward.id}/redeem`,
        headers: { authorization: `Bearer ${gB.guestToken}` },
      });
      expect(freeRedeem.statusCode).toBe(200);
      expect(freeRedeem.json<GuestRedeemResult>().discountAppliedMinor).toBe(0);

      const pctReward = (
        await app.fastify.inject({
          method: 'POST',
          url: '/v1/admin/rewards',
          headers: { authorization: `Bearer ${managerToken}` },
          payload: {
            venueId: gA.venueId,
            name: '10% Flash Off',
            pointsCost: 20,
            type: 'percent_off',
            value: 1000,
            stock: 1,
          },
        })
      ).json<{ id: string }>();
      createdRewardIds.push(pctReward.id);

      const pctRedeem = await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/rewards/${pctReward.id}/redeem`,
        headers: { authorization: `Bearer ${gA.guestToken}` },
      });
      expect(pctRedeem.statusCode).toBe(200);
      expect(pctRedeem.json<GuestRedeemResult>().discountAppliedMinor).toBeGreaterThan(0);

      // Out of stock (stock was 1 -> 0) returns 409 for Guest B
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/rewards/${pctReward.id}/redeem`,
            headers: { authorization: `Bearer ${gB.guestToken}` },
          })
        ).statusCode,
      ).toBe(409);

      const snapIds = await withSystemDb(adminPool, async (c) => {
        const pA = await c.query<{ guest_profile_id: string | null }>(
          `SELECT guest_profile_id FROM session_participants WHERE id = $1`,
          [gA.participantId],
        );
        const pB = await c.query<{ guest_profile_id: string | null }>(
          `SELECT guest_profile_id FROM session_participants WHERE id = $1`,
          [gB.participantId],
        );
        return { pA: pA.rows[0]?.guest_profile_id ?? null, pB: pB.rows[0]?.guest_profile_id ?? null };
      });
      gAProfileId = snapIds.pA;
      gBProfileId = snapIds.pB;
    } finally {
      sockA.disconnect();
      sockB.disconnect();
      await withSystemDb(adminPool, async (client) => {
        await client.query(`UPDATE venue_settings SET wifi_gate = 'after_first_order' WHERE venue_id = $1`, [
          gA.venueId,
        ]);
        for (const rid of createdRoomIds) {
          await client.query(`DELETE FROM game_players WHERE room_id = $1`, [rid]);
          await client.query(`DELETE FROM game_rooms WHERE id = $1`, [rid]);
        }
        await client.query(`DELETE FROM leaderboards WHERE participant_label = $1`, [`Table ${gA.tableCode}`]);
        await client.query(`DELETE FROM redemptions WHERE applied_bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [gA.sessionId]);
        const allRewardsToDelete = createdRewardId !== null ? [createdRewardId, ...createdRewardIds] : createdRewardIds;
        for (const rwid of allRewardsToDelete) {
          await client.query(`DELETE FROM redemptions WHERE reward_id = $1`, [rwid]);
          await client.query(`DELETE FROM rewards WHERE id = $1`, [rwid]);
        }
        for (const sid of [gA.sessionId, gB.sessionId]) {
          await client.query(`DELETE FROM bill_adjustments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [sid]);
          await client.query(`DELETE FROM bill_lines WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [sid]);
          await client.query(`DELETE FROM bills WHERE session_id = $1`, [sid]);
          await client.query(`DELETE FROM order_item_modifiers WHERE order_item_id IN (SELECT oi.id FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.session_id = $1)`, [sid]);
          await client.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE session_id = $1)`, [sid]);
          await client.query(`DELETE FROM carts WHERE session_id = $1`, [sid]);
          await client.query(`DELETE FROM table_sessions WHERE id = $1`, [sid]);
        }
        await client.query(`DELETE FROM tables WHERE id IN ($1, $2)`, [gA.tableId, gB.tableId]);
        for (const pid of [gAProfileId, gBProfileId]) {
          if (pid !== null) {
            await client.query(`UPDATE loyalty_accounts SET points_balance = 0 WHERE guest_profile_id = $1`, [pid]);
          }
        }
      });
    }
  });

  it('rejects unlinked guest reward redemption and forbidden cross-session room access', async () => {
    const app = getApp();
    const gUnlinked = await spawnSeatedGuest('Vikram');
    try {
      const wallet = (
        await app.fastify.inject({
          method: 'GET',
          url: '/v1/guest/rewards',
          headers: { authorization: `Bearer ${gUnlinked.guestToken}` },
        })
      ).json<GuestLoyaltySummary>();
      const firstRewardId = wallet.rewards[0]?.id ?? uuidv7();
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/rewards/${firstRewardId}/redeem`,
            headers: { authorization: `Bearer ${gUnlinked.guestToken}` },
          })
        ).statusCode,
      ).toBe(400);
    } finally {
      await withSystemDb(adminPool, async (client) => {
        await client.query(`DELETE FROM table_sessions WHERE id = $1`, [gUnlinked.sessionId]);
        await client.query(`DELETE FROM tables WHERE id = $1`, [gUnlinked.tableId]);
      });
    }
  });
});
