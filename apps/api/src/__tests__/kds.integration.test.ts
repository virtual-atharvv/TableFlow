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

describe('Phase P5 KDS Stations, Lifecycle, Station Isolation & Reconnect Chaos Recovery (real Postgres)', () => {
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
      JWT_ACCESS_SECRET: 'p5-test-access-secret-minimum-32-chars-01',
      JWT_REFRESH_SECRET: 'p5-test-refresh-secret-minimum-32-chars-02',
      GUEST_SESSION_SECRET: 'p5-test-guest-secret-minimum-32-chars-03',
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

  it('runs end-to-end Guest -> Confirm -> KDS Start -> Bump -> Recall -> Serve + reconnect /v1/sync chaos test', async () => {
    const app = getApp();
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
    const menu = menuRes.json<{
      menus: Array<{
        categories: Array<{
          items: Array<{ id: string; sku: string | null }>;
        }>;
      }>;
    }>();
    const allItems = menu.menus.flatMap((m) => m.categories.flatMap((c) => c.items));
    const tikka = allItems.find((i) => i.sku === 'ST-01');
    const biryani = allItems.find((i) => i.sku === 'RC-01') ?? allItems.find((i) => i.sku === 'BV-01');
    if (tikka === undefined || biryani === undefined) {
      throw new Error('Seeded menu items missing');
    }

    // Create two test prep stations + routing rule + enroll station-scoped KDS device + temp table
    const [st1Res, st2Res] = await Promise.all([
      app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/stations',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, name: 'Test Tandoor P5', color: '#ea580c', sort: 91 },
      }),
      app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/stations',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, name: 'Test Cold P5', color: '#16a34a', sort: 92 },
      }),
    ]);
    expect(st1Res.statusCode).toBe(201);
    const station1Id = st1Res.json<{ id: string }>().id;
    const station2Id = st2Res.json<{ id: string }>().id;

    const ruleRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/routing-rules',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId, stationId: station1Id, priority: 0, match: { itemId: tikka.id } },
    });
    expect(ruleRes.statusCode).toBe(201);
    const ruleId = ruleRes.json<{ id: string }>().id;

    const devRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/devices/enroll',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId, kind: 'kds', name: 'P5 Tandoor KDS', stationId: station1Id },
    });
    expect(devRes.statusCode).toBe(201);
    const { deviceId, deviceToken: kdsToken } = devRes.json<{ deviceId: string; deviceToken: string }>();

    const listDevRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/devices',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(listDevRes.statusCode).toBe(200);
    expect(listDevRes.json<{ devices: Array<{ id: string }> }>().devices.some((d) => d.id === deviceId)).toBe(true);

    const code = `K${uuidv7().slice(-4).toUpperCase()}`;
    const tblRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/tables',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId, floorId, code, label: `KDS Test ${code}` },
    });
    const tableId = tblRes.json<{ id: string }>().id;
    const rot = await app.fastify.inject({
      method: 'POST',
      url: `/v1/admin/tables/${tableId}/qr/rotate`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const sig = new URL(rot.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';

    const orderIds: string[] = [];
    let sessionId = '';
    let socket1 = ioClient(baseUrl, { auth: { deviceToken: kdsToken }, transports: ['websocket'] });

    try {
      // KDS device enforces assigned station room boundary
      await new Promise<void>((resolve, reject) => {
        socket1.on('connect', () => {
          socket1.emit(
            'room:join',
            `venue:${venueId}:station:${station2Id}`,
            (badAck: { ok: boolean }) => {
              if (badAck.ok) {
                reject(new Error('KDS device unexpectedly joined foreign station'));
                return;
              }
              socket1.emit(
                'room:join',
                `venue:${venueId}:station:${station1Id}`,
                (okAck: { ok: boolean }) => {
                  if (okAck.ok) {
                    resolve();
                  } else {
                    reject(new Error('KDS device failed to join own station'));
                  }
                },
              );
            },
          );
        });
        socket1.on('connect_error', reject);
      });

      const receivedEvents: EventEnvelope[] = [];
      socket1.on('event', (ev: EventEnvelope) => {
        receivedEvents.push(ev);
      });

      // Guest scans, orders Tikka -> routed automatically by routing_rule to station1Id
      const scanRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        remoteAddress: '10.5.0.1',
        payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'KdsGuest' },
      });
      const gBody = scanRes.json<{ sessionId: string; guestToken: string }>();
      sessionId = gBody.sessionId;

      await app.fastify.inject({
        method: 'PUT',
        url: '/v1/guest/cart/items',
        headers: { authorization: `Bearer ${gBody.guestToken}` },
        payload: { itemId: tikka.id, qty: 1 },
      });
      const order1Res = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: { authorization: `Bearer ${gBody.guestToken}` },
        payload: { ageConfirmed: false },
      });
      const order1 = order1Res.json<OrderSummary>();
      orderIds.push(order1.id);

      await app.fastify.inject({
        method: 'POST',
        url: `/v1/orders/${order1.id}/confirm`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: {},
      });

      await getApp().outboxPublisher.flushOnce();
      await new Promise((r) => setTimeout(r, 80));
      expect(receivedEvents.some((e) => e.type === 'kds.ticket.created')).toBe(true);
      const lastSeqBeforeDisconnect = receivedEvents[receivedEvents.length - 1]?.seq ?? 0;

      // Read active tickets using KDS device token
      const kdsList = await app.fastify.inject({
        method: 'GET',
        url: `/v1/kds/tickets?stationId=${station1Id}`,
        headers: { 'x-device-token': kdsToken },
      });
      expect(kdsList.statusCode).toBe(200);
      const ticket1 = kdsList.json<{ tickets: KdsTicketView[] }>().tickets.find((t) => t.orderId === order1.id);
      expect(ticket1).toBeDefined();
      const oiId = ticket1?.items[0]?.id ?? '';

      // Simulate WS network outage (disconnect client), perform KDS start -> bump + fire round 2 while disconnected
      socket1.disconnect();

      const prepRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/kds/items/${oiId}/start-preparing`,
        headers: { 'x-device-token': kdsToken },
      });
      expect(prepRes.statusCode).toBe(200);
      expect(prepRes.json<{ status: string }>().status).toBe('preparing');

      const bumpRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/kds/items/${oiId}/bump`,
        headers: { 'x-device-token': kdsToken },
      });
      expect(bumpRes.statusCode).toBe(200);
      expect(bumpRes.json<{ status: string; orderStatus: string }>().orderStatus).toBe('ready');

      // Place + confirm round 2 during outage
      const r2Res = await app.fastify.inject({
        method: 'POST',
        url: '/v1/orders',
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: { tableId, items: [{ itemId: tikka.id, qty: 1 }], autoFire: true },
      });
      orderIds.push(r2Res.json<{ orderId: string }>().orderId);

      // Reconnect Socket.IO & run /v1/sync catchup -> zero missed events!
      socket1 = ioClient(baseUrl, { auth: { deviceToken: kdsToken }, transports: ['websocket'] });
      await new Promise<void>((resolve, reject) => {
        socket1.on('connect', () => {
          resolve();
        });
        socket1.on('connect_error', reject);
      });

      const syncRes = await app.fastify.inject({
        method: 'GET',
        url: `/v1/sync?room=${encodeURIComponent(`venue:${venueId}:station:${station1Id}`)}&sinceSeq=${lastSeqBeforeDisconnect}`,
        headers: { 'x-device-token': kdsToken },
      });
      expect(syncRes.statusCode).toBe(200);
      const missedTypes = syncRes.json<{ events: EventEnvelope[] }>().events.map((e) => e.type);
      expect(missedTypes).toContain('kds.ticket.bumped');
      expect(missedTypes).toContain('kds.ticket.created');

      // Recall ready item -> reverts parent order from 'ready' back to 'in_progress'
      const recallRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/kds/items/${oiId}/recall`,
        headers: { 'x-device-token': kdsToken },
      });
      expect(recallRes.statusCode).toBe(200);
      expect(recallRes.json<{ status: string; orderStatus: string }>().status).toBe('preparing');
      expect(recallRes.json<{ orderStatus: string }>().orderStatus).toBe('in_progress');

      // Re-bump -> Serve (kitchen device lacks ITEM_SERVE -> 403, waiter succeeds -> 200 completed)
      await app.fastify.inject({
        method: 'POST',
        url: `/v1/kds/items/${oiId}/bump`,
        headers: { 'x-device-token': kdsToken },
      });

      const kdsServeForbidden = await app.fastify.inject({
        method: 'POST',
        url: `/v1/kds/items/${oiId}/serve`,
        headers: { 'x-device-token': kdsToken },
      });
      expect(kdsServeForbidden.statusCode).toBe(403);

      const waiterServeOk = await app.fastify.inject({
        method: 'POST',
        url: `/v1/kds/items/${oiId}/serve`,
        headers: { authorization: `Bearer ${waiterToken}` },
      });
      expect(waiterServeOk.statusCode).toBe(200);
      expect(waiterServeOk.json<{ status: string; orderStatus: string }>().orderStatus).toBe('completed');

      // Admin list & station isolation checks + 404/409 negatives
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: '/v1/admin/stations',
            headers: { authorization: `Bearer ${managerToken}` },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: '/v1/admin/routing-rules',
            headers: { authorization: `Bearer ${managerToken}` },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: `/v1/kds/tickets?stationId=${station2Id}`,
            headers: { 'x-device-token': kdsToken },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: '/v1/kds/tickets?expo=true&includeReady=true',
            headers: { authorization: `Bearer ${managerToken}` },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/kds/items/019372a1-0000-7000-8000-000000000999/bump',
            headers: { 'x-device-token': kdsToken },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/kds/items/${oiId}/start-preparing`,
            headers: { 'x-device-token': kdsToken },
          })
        ).statusCode,
      ).toBe(409);

      // Clean delete routing rule & test stations via API
      expect(
        (
          await app.fastify.inject({
            method: 'DELETE',
            url: `/v1/admin/routing-rules/${ruleId}`,
            headers: { authorization: `Bearer ${managerToken}` },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.fastify.inject({
            method: 'DELETE',
            url: `/v1/admin/stations/${station2Id}`,
            headers: { authorization: `Bearer ${managerToken}` },
          })
        ).statusCode,
      ).toBe(200);
    } finally {
      socket1.disconnect();
      await app.fastify.inject({
        method: 'POST',
        url: `/v1/devices/${deviceId}/revoke`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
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
        await c.query(`DELETE FROM stations WHERE id = ANY($1::uuid[])`, [[station1Id, station2Id]]);
        await c.query(`DELETE FROM tables WHERE id = $1`, [tableId]);
      });
    }
  });
});
