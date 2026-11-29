import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  parseEnv,
  uuidv7,
  type AuthTokenResponse,
  type OrderSummary,
  type StaffOrderView,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('Phase P4 Staff Orders Inbox, Double-Confirm Lock, Routing, Void & Table Ops (real Postgres)', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;
  let baseUrl = '';
  let managerToken = '';
  let waiterToken = '';
  let kitchenToken = '';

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
      JWT_ACCESS_SECRET: 'p4-test-access-secret-minimum-32-chars-01',
      JWT_REFRESH_SECRET: 'p4-test-refresh-secret-minimum-32-chars-02',
      GUEST_SESSION_SECRET: 'p4-test-guest-secret-minimum-32-chars-03',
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
    expect(mLogin.statusCode).toBe(200);
    expect(wLogin.statusCode).toBe(200);
    managerToken = mLogin.json<AuthTokenResponse>().accessToken;
    waiterToken = wLogin.json<AuthTokenResponse>().accessToken;
    kitchenToken = managerToken;
  });

  afterAll(async () => {
    if (built !== undefined) {
      await built.close();
    }
    await pool.end();
    await adminPool.end();
  });

  it('guards double-confirm race, routes and fires tickets in < 500ms, enforces void RBAC, and supports reject + table ops', async () => {
    const app = getApp();
    const floorsRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/floors',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const floors = floorsRes.json<{ venueId: string; floors: Array<{ id: string }> }>();
    const floorId = floors.floors[0]?.id ?? '';
    const venueId = floors.venueId;

    // Create 2 temporary tables + a routing rule override
    const code1 = `P4A${uuidv7().slice(-3).toUpperCase()}`;
    const code2 = `P4B${uuidv7().slice(-3).toUpperCase()}`;
    const [t1Res, t2Res] = await Promise.all([
      app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, floorId, code: code1, label: `P4 Table ${code1}` },
      }),
      app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, floorId, code: code2, label: `P4 Table ${code2}` },
      }),
    ]);
    const t1Id = t1Res.json<{ id: string }>().id;
    const t2Id = t2Res.json<{ id: string }>().id;

    const rot1 = await app.fastify.inject({
      method: 'POST',
      url: `/v1/admin/tables/${t1Id}/qr/rotate`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const sig1 = new URL(rot1.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';

    const menuRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/public/venues/spiceco/menu',
    });
    const allItems = menuRes
      .json<{
        menus: Array<{ categories: Array<{ items: Array<{ id: string; sku: string | null }> }> }>;
      }>()
      .menus.flatMap((m) => m.categories.flatMap((c) => c.items));
    const tikka = allItems.find((i) => i.sku === 'ST-01');
    const chai = allItems.find((i) => i.sku === 'BV-01');
    if (tikka === undefined || chai === undefined) {
      throw new Error('Seeded menu items missing');
    }

    const createdOrderIds: string[] = [];
    const createdSessionIds: string[] = [];

    const kdsSocket = ioClient(baseUrl, {
      auth: { token: kitchenToken },
      transports: ['websocket'],
    });

    try {
      await new Promise<void>((resolve, reject) => {
        kdsSocket.on('connect', () => {
          kdsSocket.emit('room:join', `venue:${venueId}:expo`, (ack: { ok: boolean }) => {
            if (ack.ok) {
              resolve();
            } else {
              reject(new Error('Failed to join expo room'));
            }
          });
        });
        kdsSocket.on('connect_error', reject);
      });
      const expoEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
      kdsSocket.on('event', (ev: { type: string; payload: Record<string, unknown> }) => {
        expoEvents.push(ev);
      });

      // Guest places submitted order on T1
      const scanRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        remoteAddress: '10.4.0.1',
        payload: { venueSlug: 'spiceco', tableCode: code1, k: sig1, displayName: 'Host' },
      });
      const gSess = scanRes.json<{ sessionId: string; guestToken: string }>();
      createdSessionIds.push(gSess.sessionId);

      await app.fastify.inject({
        method: 'PUT',
        url: '/v1/guest/cart/items',
        headers: { authorization: `Bearer ${gSess.guestToken}` },
        payload: { itemId: tikka.id, qty: 2 },
      });
      const orderSubRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: { authorization: `Bearer ${gSess.guestToken}` },
        payload: { ageConfirmed: false },
      });
      expect(orderSubRes.statusCode).toBe(201);
      const guestOrder = orderSubRes.json<OrderSummary>();
      createdOrderIds.push(guestOrder.id);

      // Staff inbox lists submitted order
      const inboxRes = await app.fastify.inject({
        method: 'GET',
        url: `/v1/orders?tableId=${t1Id}`,
        headers: { authorization: `Bearer ${waiterToken}` },
      });
      expect(inboxRes.statusCode).toBe(200);
      const inboxOrders = inboxRes.json<{ orders: StaffOrderView[] }>().orders;
      expect(inboxOrders[0]?.status).toBe('submitted');

      // Double-confirm concurrency guard & latency check (< 500 ms)
      const startedAt = performance.now();
      const [c1, c2] = await Promise.all([
        app.fastify.inject({
          method: 'POST',
          url: `/v1/orders/${guestOrder.id}/confirm`,
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: {},
        }),
        app.fastify.inject({
          method: 'POST',
          url: `/v1/orders/${guestOrder.id}/confirm`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: {},
        }),
      ]);
      const elapsedMs = performance.now() - startedAt;
      expect(elapsedMs).toBeLessThan(500);

      const statuses = [c1.statusCode, c2.statusCode].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);

      // Expo WS receives kds.ticket.created
      await getApp().outboxPublisher.flushOnce();
      await new Promise((r) => setTimeout(r, 80));
      expect(
        expoEvents.some(
          (e) => e.type === 'kds.ticket.created' && e.payload['orderId'] === guestOrder.id,
        ),
      ).toBe(true);

      // Staff-assisted order on T2 + autoFire:false -> reject flow
      const assistedUnconfirmed = await app.fastify.inject({
        method: 'POST',
        url: '/v1/orders',
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: {
          tableId: t2Id,
          items: [{ itemId: chai.id, qty: 1 }],
          autoFire: false,
        },
      });
      expect(assistedUnconfirmed.statusCode).toBe(201);
      const assistedBody = assistedUnconfirmed.json<{
        orderId: string;
        sessionId: string;
        status: string;
      }>();
      createdOrderIds.push(assistedBody.orderId);
      createdSessionIds.push(assistedBody.sessionId);
      expect(assistedBody.status).toBe('submitted');

      const rejectRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/orders/${assistedBody.orderId}/reject`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: { reason: 'Tea urn cleaning in progress', suggestedItemIds: [tikka.id] },
      });
      expect(rejectRes.statusCode).toBe(200);
      expect(rejectRes.json<{ status: string }>().status).toBe('rejected');

      // Void RBAC test: waiter voids fired item (200), cannot void served item (403), manager comps served item (200)
      const oiId = guestOrder.items[0]?.id ?? '';
      const waiterVoidFired = await app.fastify.inject({
        method: 'POST',
        url: `/v1/order-items/${oiId}/void`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: { reason: 'Guest changed mind' },
      });
      expect(waiterVoidFired.statusCode).toBe(200);
      expect(waiterVoidFired.json<{ status: string }>().status).toBe('voided');

      // Add staff-assisted auto-fired order on t1 and mark item served in DB to test void_served RBAC
      const servedOrderRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/orders',
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: { tableId: t1Id, items: [{ itemId: chai.id, qty: 2 }], autoFire: true },
      });
      expect(servedOrderRes.statusCode).toBe(201);
      const servedOrderId = servedOrderRes.json<{ orderId: string }>().orderId;
      createdOrderIds.push(servedOrderId);

      let servedItemId = '';
      await withSystemDb(adminPool, async (c) => {
        const res = await c.query<{ id: string }>(
          `UPDATE order_items SET status = 'served', served_at = NOW()
           WHERE order_id = $1 RETURNING id`,
          [servedOrderId],
        );
        servedItemId = res.rows[0]?.id ?? '';
      });

      const waiterVoidServed = await app.fastify.inject({
        method: 'POST',
        url: `/v1/order-items/${servedItemId}/void`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: { reason: 'Spilled drink' },
      });
      expect(waiterVoidServed.statusCode).toBe(403);

      const managerCompServed = await app.fastify.inject({
        method: 'POST',
        url: `/v1/order-items/${servedItemId}/void`,
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { reason: 'Customer satisfaction comp', comp: true },
      });
      expect(managerCompServed.statusCode).toBe(200);
      expect(managerCompServed.json<{ orderStatus: string }>().orderStatus).toBe('completed');

      // Table transfer (gSess T1 -> free table? First mark T2 occupied? Wait: merge T1 into T2 then free!)
      const freeWhileActive = await app.fastify.inject({
        method: 'PATCH',
        url: `/v1/tables/${t2Id}/status`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: { status: 'free' },
      });
      expect(freeWhileActive.statusCode).toBe(409);

      // Merge T1 session into T2 session, then verify T1 status is free & transfer T2 -> T1 works
      const mergeRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/sessions/${gSess.sessionId}/merge`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: { targetSessionId: assistedBody.sessionId },
      });
      expect(mergeRes.statusCode).toBe(200);

      const transferRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/sessions/${assistedBody.sessionId}/transfer`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: { toTableId: t1Id },
      });
      expect(transferRes.statusCode).toBe(200);
      expect(transferRes.json<{ toTableId: string }>().toTableId).toBe(t1Id);

      // T2 can now be set dirty -> free cleanly
      const dirtyT2 = await app.fastify.inject({
        method: 'PATCH',
        url: `/v1/tables/${t2Id}/status`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: { status: 'dirty' },
      });
      expect(dirtyT2.statusCode).toBe(200);
      const freeT2 = await app.fastify.inject({
        method: 'PATCH',
        url: `/v1/tables/${t2Id}/status`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: { status: 'free' },
      });
      expect(freeT2.statusCode).toBe(200);
    } finally {
      kdsSocket.disconnect();
      await withSystemDb(adminPool, async (c) => {
        if (createdOrderIds.length > 0) {
          await c.query(
            `DELETE FROM order_item_modifiers WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ANY($1::uuid[]))`,
            [createdOrderIds],
          );
          await c.query(`DELETE FROM order_items WHERE order_id = ANY($1::uuid[])`, [createdOrderIds]);
          await c.query(`DELETE FROM orders WHERE id = ANY($1::uuid[])`, [createdOrderIds]);
        }
        if (createdSessionIds.length > 0) {
          await c.query(`DELETE FROM carts WHERE session_id = ANY($1::uuid[])`, [createdSessionIds]);
          await c.query(`DELETE FROM table_sessions WHERE id = ANY($1::uuid[])`, [createdSessionIds]);
        }
        await c.query(`DELETE FROM tables WHERE id = ANY($1::uuid[])`, [[t1Id, t2Id]]);
      });
    }
  });

  it('covers routing rules, staff-assisted modifiers/variants, station overrides, and error paths', async () => {
    const app = getApp();
    const floorsRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/floors',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const floors = floorsRes.json<{ venueId: string; floors: Array<{ id: string }> }>();
    const floorId = floors.floors[0]?.id ?? '';
    const venueId = floors.venueId;

    const code1 = `E4A${uuidv7().slice(-3).toUpperCase()}`;
    const code2 = `E4B${uuidv7().slice(-3).toUpperCase()}`;
    const [t1Res, t2Res] = await Promise.all([
      app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, floorId, code: code1, label: `ErrTable ${code1}` },
      }),
      app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, floorId, code: code2, label: `ErrTable ${code2}` },
      }),
    ]);
    const t1Id = t1Res.json<{ id: string }>().id;
    const t2Id = t2Res.json<{ id: string }>().id;

    const menuRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/public/venues/spiceco/menu',
    });
    const menu = menuRes.json<{
      menus: Array<{
        categories: Array<{
          items: Array<{
            id: string;
            sku: string | null;
            variants: Array<{ id: string }>;
          }>;
        }>;
      }>;
      modifierGroups: Array<{ id: string; modifiers: Array<{ id: string }> }>;
    }>();
    const tikka = menu.menus.flatMap((m) => m.categories.flatMap((c) => c.items)).find((i) => i.sku === 'ST-01');
    const modId = menu.modifierGroups[0]?.modifiers[0]?.id;
    if (tikka === undefined || modId === undefined) {
      throw new Error('Seeded dish/modifier missing');
    }

    let tempRuleId = '';
    let tempStationId = '';
    const orderIds: string[] = [];
    const sessionIds: string[] = [];

    try {
      // Seed a routing rule + read station ID
      await withSystemDb(adminPool, async (c) => {
        const stRes = await c.query<{ id: string; tenant_id: string }>(
          `SELECT id, tenant_id FROM stations WHERE venue_id = $1 LIMIT 1`,
          [venueId],
        );
        const st = stRes.rows[0];
        if (st !== undefined) {
          tempStationId = st.id;
          tempRuleId = uuidv7();
          await c.query(
            `INSERT INTO routing_rules (id, tenant_id, venue_id, match, station_id, priority)
             VALUES ($1, $2, $3, $4::jsonb, $5, 1)`,
            [tempRuleId, st.tenant_id, venueId, JSON.stringify({ itemId: tikka.id }), st.id],
          );
        }
      });

      // Empty inbox initially for t1
      const emptyInbox = await app.fastify.inject({
        method: 'GET',
        url: `/v1/orders?tableId=${t1Id}`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
      expect(emptyInbox.statusCode).toBe(200);
      expect(emptyInbox.json<{ orders: unknown[] }>().orders).toHaveLength(0);

      // Staff-assisted order with variant + modifier + autoFire:false, then confirm with version check & stationOverrides
      const placed = await app.fastify.inject({
        method: 'POST',
        url: '/v1/orders',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: {
          tableId: t1Id,
          items: [
            {
              itemId: tikka.id,
              variantId: tikka.variants[0]?.id ?? null,
              modifierIds: [modId],
              qty: 1,
              notes: 'Allergy checked',
              course: 1,
            },
          ],
          autoFire: false,
        },
      });
      expect(placed.statusCode).toBe(201);
      const { orderId, sessionId } = placed.json<{ orderId: string; sessionId: string }>();
      orderIds.push(orderId);
      sessionIds.push(sessionId);

      // Hydrate GET /v1/orders including non-voided and later voided item recomputation
      const listRes = await app.fastify.inject({
        method: 'GET',
        url: `/v1/orders?venueId=${venueId}&status=submitted`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
      expect(listRes.statusCode).toBe(200);
      const listedOrder = listRes.json<{ orders: StaffOrderView[] }>().orders.find((o) => o.id === orderId);
      const firstOiId = listedOrder?.items[0]?.id ?? '';

      // Confirm version mismatch (409), reject version mismatch (409), then valid confirm with stationOverrides
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/orders/${orderId}/confirm`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { expectedVersion: 999 },
          })
        ).statusCode,
      ).toBe(409);

      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/orders/${orderId}/reject`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { expectedVersion: 999, reason: 'Bad ver' },
          })
        ).statusCode,
      ).toBe(409);

      const confirmOverride = await app.fastify.inject({
        method: 'POST',
        url: `/v1/orders/${orderId}/confirm`,
        headers: { authorization: `Bearer ${managerToken}` },
        payload:
          tempStationId.length > 0
            ? { stationOverrides: [{ orderItemId: firstOiId, stationId: tempStationId }] }
            : {},
      });
      expect(confirmOverride.statusCode).toBe(200);

      // Already confirmed order cannot be rejected (409)
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/orders/${orderId}/reject`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { reason: 'Too late' },
          })
        ).statusCode,
      ).toBe(409);

      // Void item twice (second throws 409) & verify GET /v1/orders still computes voided exclusion cleanly
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/order-items/${firstOiId}/void`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { reason: 'Duplicate', comp: false },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/order-items/${firstOiId}/void`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { reason: 'Again' },
          })
        ).statusCode,
      ).toBe(409);

      const postVoidList = await app.fastify.inject({
        method: 'GET',
        url: `/v1/orders?tableId=${t1Id}`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
      expect(postVoidList.statusCode).toBe(200);
      expect(postVoidList.json<{ orders: StaffOrderView[] }>().orders[0]?.totalMinor).toBe(0);

      // 404 / 400 / 409 negative checks across confirm, reject, assisted order, void, transfer, merge, table status
      const missingId = '019372a1-0000-7000-8000-000000000999';
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/orders/${missingId}/confirm`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: {},
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/orders/${missingId}/reject`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { reason: 'Missing' },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/order-items/${missingId}/void`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { reason: 'Missing' },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/orders',
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { tableId: missingId, items: [{ itemId: tikka.id, qty: 1 }] },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/orders',
            headers: { authorization: `Bearer ${managerToken}` },
            payload: {
              tableId: t2Id,
              items: [{ itemId: tikka.id, modifierIds: [missingId], qty: 1 }],
            },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/sessions/${sessionId}/transfer`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { toTableId: t1Id },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/sessions/${sessionId}/transfer`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { toTableId: missingId },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/sessions/${missingId}/transfer`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { toTableId: t2Id },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/sessions/${sessionId}/merge`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { targetSessionId: sessionId },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/sessions/${sessionId}/merge`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { targetSessionId: missingId },
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await app.fastify.inject({
            method: 'PATCH',
            url: `/v1/tables/${missingId}/status`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { status: 'blocked' },
          })
        ).statusCode,
      ).toBe(404);
    } finally {
      await withSystemDb(adminPool, async (c) => {
        if (tempRuleId.length > 0) {
          await c.query(`DELETE FROM routing_rules WHERE id = $1`, [tempRuleId]);
        }
        if (orderIds.length > 0) {
          await c.query(
            `DELETE FROM order_item_modifiers WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ANY($1::uuid[]))`,
            [orderIds],
          );
          await c.query(`DELETE FROM order_items WHERE order_id = ANY($1::uuid[])`, [orderIds]);
          await c.query(`DELETE FROM orders WHERE id = ANY($1::uuid[])`, [orderIds]);
        }
        if (sessionIds.length > 0) {
          await c.query(`DELETE FROM carts WHERE session_id = ANY($1::uuid[])`, [sessionIds]);
          await c.query(`DELETE FROM table_sessions WHERE id = ANY($1::uuid[])`, [sessionIds]);
        }
        await c.query(`DELETE FROM tables WHERE id = ANY($1::uuid[])`, [[t1Id, t2Id]]);
      });
    }
  });
});
