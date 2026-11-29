import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  parseEnv,
  uuidv7,
  type AuthTokenResponse,
  type EventEnvelope,
  type KdsTicketView,
  type OrderSummary,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('Phase P5 Real 60s Wall-Clock KDS Network-Loss Chaos Test', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;
  let baseUrl = '';
  let managerToken = '';
  let waiterToken = '';

  beforeAll(async () => {
    const env = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      ...testRedisConfig(),
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'p5-chaos60-access-secret-min-32-chars-01',
      JWT_REFRESH_SECRET: 'p5-chaos60-refresh-secret-min-32-chars-02',
      GUEST_SESSION_SECRET: 'p5-chaos60-guest-secret-min-32-chars-03',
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

  it(
    'recovers cleanly with zero missed or duplicate tickets after 60.5s real wall-clock KDS disconnection',
    async () => {
      if (built === undefined) {
        throw new Error('App not initialized');
      }
      const app = built;

      const floorsRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/admin/floors',
        headers: { authorization: `Bearer ${managerToken}` },
      });
      const floors = floorsRes.json<{ venueId: string; floors: Array<{ id: string }> }>();
      const venueId = floors.venueId;
      const floorId = floors.floors[0]?.id ?? '';

      const menuRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/public/venues/spiceco/menu',
      });
      const tikka = menuRes
        .json<{
          menus: Array<{ categories: Array<{ items: Array<{ id: string; sku: string | null }> }> }>;
        }>()
        .menus.flatMap((m) => m.categories.flatMap((c) => c.items))
        .find((i) => i.sku === 'ST-01');
      if (tikka === undefined) {
        throw new Error('Seeded ST-01 missing');
      }

      const stRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/stations',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, name: 'Chaos60 Station', color: '#ea580c', sort: 95 },
      });
      const stationId = stRes.json<{ id: string }>().id;

      const ruleRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/routing-rules',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, stationId, priority: 0, match: { itemId: tikka.id } },
      });
      const ruleId = ruleRes.json<{ id: string }>().id;

      const devRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/devices/enroll',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, kind: 'kds', name: 'Chaos60 KDS', stationId },
      });
      const { deviceId, deviceToken } = devRes.json<{ deviceId: string; deviceToken: string }>();

      const code = `W${uuidv7().slice(-4).toUpperCase()}`;
      const tblRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, floorId, code, label: `Chaos60 ${code}` },
      });
      const tableId = tblRes.json<{ id: string }>().id;
      const rot = await app.fastify.inject({
        method: 'POST',
        url: `/v1/admin/tables/${tableId}/qr/rotate`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
      const sig = new URL(rot.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';

      const stationRoom = `venue:${venueId}:station:${stationId}`;
      const orderIds: string[] = [];
      let sessionId = '';
      let kdsSocket = ioClient(baseUrl, {
        auth: { deviceToken },
        transports: ['websocket'],
      });

      try {
        await new Promise<void>((resolve, reject) => {
          kdsSocket.on('connect', () => {
            kdsSocket.emit('room:join', stationRoom, (ack: { ok: boolean }) => {
              if (ack.ok) resolve();
              else reject(new Error('Failed to join station room'));
            });
          });
          kdsSocket.on('connect_error', reject);
        });

        const preDisconnectEvents: EventEnvelope[] = [];
        kdsSocket.on('event', (ev: EventEnvelope) => {
          preDisconnectEvents.push(ev);
        });

        // Baseline order 1 delivered via LISTEN/NOTIFY before outage
        const scan = await app.fastify.inject({
          method: 'POST',
          url: '/v1/guest/sessions/resolve',
          remoteAddress: '10.55.0.1',
          payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'ChaosGuest' },
        });
        const guest = scan.json<{ sessionId: string; guestToken: string }>();
        sessionId = guest.sessionId;

        await app.fastify.inject({
          method: 'PUT',
          url: '/v1/guest/cart/items',
          headers: { authorization: `Bearer ${guest.guestToken}` },
          payload: { itemId: tikka.id, qty: 1 },
        });
        const o1Res = await app.fastify.inject({
          method: 'POST',
          url: '/v1/guest/orders',
          headers: { authorization: `Bearer ${guest.guestToken}` },
          payload: { ageConfirmed: false },
        });
        const order1 = o1Res.json<OrderSummary>();
        orderIds.push(order1.id);

        await app.fastify.inject({
          method: 'POST',
          url: `/v1/orders/${order1.id}/confirm`,
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: {},
        });

        // Wait up to 2s for LISTEN/NOTIFY delivery without manual flushOnce()
        for (let i = 0; i < 40; i += 1) {
          if (preDisconnectEvents.some((e) => e.type === 'kds.ticket.created')) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const seq1 = preDisconnectEvents.find((e) => e.type === 'kds.ticket.created')?.seq;
        expect(seq1).toBeTypeOf('number');

        const kdsList1 = await app.fastify.inject({
          method: 'GET',
          url: `/v1/kds/tickets?stationId=${stationId}`,
          headers: { 'x-device-token': deviceToken },
        });
        const oi1 = kdsList1
          .json<{ tickets: KdsTicketView[] }>()
          .tickets.find((t) => t.orderId === order1.id)?.items[0]?.id;
        expect(oi1).toBeTruthy();

        // Disconnect KDS and hold real wall-clock outage for > 60 seconds (60,500 ms)
        kdsSocket.disconnect();
        const dropStartedAt = Date.now();

        await new Promise((r) => setTimeout(r, 20_000));
        await app.fastify.inject({
          method: 'POST',
          url: `/v1/kds/items/${oi1 ?? ''}/start-preparing`,
          headers: { authorization: `Bearer ${managerToken}` },
        });
        await app.fastify.inject({
          method: 'POST',
          url: `/v1/kds/items/${oi1 ?? ''}/bump`,
          headers: { authorization: `Bearer ${managerToken}` },
        });

        await new Promise((r) => setTimeout(r, 20_000));
        const o2Res = await app.fastify.inject({
          method: 'POST',
          url: '/v1/orders',
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: { tableId, items: [{ itemId: tikka.id, qty: 1 }], autoFire: true },
        });
        expect(o2Res.statusCode).toBe(201);
        const order2Id = o2Res.json<{ orderId: string }>().orderId;
        orderIds.push(order2Id);

        const remainingMs = Math.max(0, 60_500 - (Date.now() - dropStartedAt));
        await new Promise((r) => setTimeout(r, remainingMs));
        const elapsedMs = Date.now() - dropStartedAt;
        expect(elapsedMs).toBeGreaterThanOrEqual(60_000);
        console.log(`KDS_60S_WALL_CLOCK_OUTAGE_ELAPSED_MS=${elapsedMs}`);

        // Reconnect and sync missed events via /v1/sync
        kdsSocket = ioClient(baseUrl, {
          auth: { deviceToken },
          transports: ['websocket'],
        });
        await new Promise<void>((resolve, reject) => {
          kdsSocket.on('connect', () => {
            kdsSocket.emit('room:join', stationRoom, (ack: { ok: boolean }) => {
              if (ack.ok) resolve();
              else reject(new Error('Reconnect room join failed'));
            });
          });
          kdsSocket.on('connect_error', reject);
        });

        const syncRes = await app.fastify.inject({
          method: 'GET',
          url: `/v1/sync?room=${encodeURIComponent(stationRoom)}&sinceSeq=${seq1 ?? 0}`,
          headers: { 'x-device-token': deviceToken },
        });
        expect(syncRes.statusCode).toBe(200);
        const missed = syncRes.json<{ events: EventEnvelope[] }>().events;
        const missedIds = missed.map((e) => e.id);
        expect(new Set(missedIds).size).toBe(missedIds.length);
        expect(missed.some((e) => e.type === 'kds.ticket.bumped')).toBe(true);
        expect(
          missed.some(
            (e) => e.type === 'kds.ticket.created' && e.payload['orderId'] === order2Id,
          ),
        ).toBe(true);

        const postList = await app.fastify.inject({
          method: 'GET',
          url: `/v1/kds/tickets?stationId=${stationId}&includeReady=true`,
          headers: { 'x-device-token': deviceToken },
        });
        expect(postList.statusCode).toBe(200);
        const tickets = postList.json<{ tickets: KdsTicketView[] }>().tickets;
        expect(tickets.some((t) => t.orderId === order1.id && t.orderStatus === 'ready')).toBe(true);
        expect(tickets.some((t) => t.orderId === order2Id)).toBe(true);
      } finally {
        kdsSocket.disconnect();
        await withSystemDb(adminPool, async (c) => {
          if (orderIds.length > 0) {
            await c.query(
              `DELETE FROM order_item_modifiers WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ANY($1::uuid[]))`,
              [orderIds],
            );
            await c.query(`DELETE FROM order_items WHERE order_id = ANY($1::uuid[])`, [orderIds]);
            await c.query(`DELETE FROM orders WHERE id = ANY($1::uuid[])`, [orderIds]);
          }
          if (sessionId.length > 0) {
            await c.query(`DELETE FROM carts WHERE session_id = $1`, [sessionId]);
            await c.query(`DELETE FROM table_sessions WHERE id = $1`, [sessionId]);
          }
          await c.query(`DELETE FROM routing_rules WHERE id = $1`, [ruleId]);
          await c.query(`DELETE FROM devices WHERE id = $1`, [deviceId]);
          await c.query(`DELETE FROM stations WHERE id = $1`, [stationId]);
          await c.query(`DELETE FROM tables WHERE id = $1`, [tableId]);
        });
      }
    },
    90_000,
  );
});
