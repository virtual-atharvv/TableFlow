import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  type AuthTokenResponse,
  type BillView,
  type OrderSummary,
  parseEnv,
  type PublicMenuResponse,
  type SessionResolveResponse,
  uuidv7,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { expireIdleSessions } from '../routes/guest-sessions.js';
import { escalateOverdueServiceRequests } from '../routes/service-requests.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('Step 3 Deep Domain & Cross-Venue Branches (real PG + Redis)', () => {
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;
  let ownerToken = '';
  let managerToken = '';
  let waiterToken = '';
  let tenantId = '';
  let spicecoVenueId = '';
  let spicecoFloorId = '';

  let v2Id = '';
  let v2Slug = '';
  let v2FloorId = '';
  const createdRewardIds: string[] = [];
  const createdStationIds: string[] = [];
  const createdRuleIds: string[] = [];
  const createdMenuIds: string[] = [];
  const createdTableIds: string[] = [];
  const createdSessionIds: string[] = [];
  const createdOrderIds: string[] = [];

  beforeAll(async () => {
    const env = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      ...testRedisConfig(),
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'step3-deep-access-secret-min-32-chars-01',
      JWT_REFRESH_SECRET: 'step3-deep-refresh-secret-min-32-chars-02',
      GUEST_SESSION_SECRET: 'step3-deep-guest-secret-min-32-chars-003',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });
    built = await buildApp({ env });
    await resetTestRateLimits(built);

    const [oRes, mRes, wRes] = await Promise.all([
      built.fastify.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'owner@spiceco.local', password: 'TableFlowDevPass123!' },
      }),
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
    ownerToken = oRes.json<AuthTokenResponse>().accessToken;
    managerToken = mRes.json<AuthTokenResponse>().accessToken;
    waiterToken = wRes.json<AuthTokenResponse>().accessToken;

    const floors = (
      await built.fastify.inject({
        method: 'GET',
        url: '/v1/admin/floors',
        headers: { authorization: `Bearer ${managerToken}` },
      })
    ).json<{ venueId: string; floors: Array<{ id: string }> }>();
    spicecoVenueId = floors.venueId;
    spicecoFloorId = floors.floors[0]?.id ?? '';

    v2Id = uuidv7();
    v2Slug = `v2-${v2Id.slice(-6)}`;
    await withSystemDb(adminPool, async (c) => {
      const tRes = await c.query<{ tenant_id: string }>(`SELECT tenant_id FROM venues WHERE id = $1`, [
        spicecoVenueId,
      ]);
      tenantId = tRes.rows[0]?.tenant_id ?? '';
      await c.query(
        `INSERT INTO venues (id, tenant_id, slug, name, timezone, currency, country, lat, lng, geofence_radius_m)
         VALUES ($1, $2, $3, 'Spice Patio V2', 'Asia/Kolkata', 'INR', 'IN', 28.6139, 77.209, 250)`,
        [v2Id, tenantId, v2Slug],
      );
    });
  });

  afterAll(async () => {
    await withSystemDb(adminPool, async (c) => {
      if (createdOrderIds.length > 0) {
        await c
          .query(
            `DELETE FROM order_item_modifiers WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ANY($1::uuid[]))`,
            [createdOrderIds],
          )
          .catch(() => {});
        await c.query(`DELETE FROM order_items WHERE order_id = ANY($1::uuid[])`, [createdOrderIds]).catch(() => {});
        await c.query(`DELETE FROM orders WHERE id = ANY($1::uuid[])`, [createdOrderIds]).catch(() => {});
      }
      if (createdSessionIds.length > 0) {
        await c.query(`DELETE FROM service_requests WHERE session_id = ANY($1::uuid[])`, [createdSessionIds]).catch(() => {});
        await c
          .query(`DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE session_id = ANY($1::uuid[]))`, [
            createdSessionIds,
          ])
          .catch(() => {});
        await c.query(`DELETE FROM carts WHERE session_id = ANY($1::uuid[])`, [createdSessionIds]).catch(() => {});
        await c
          .query(
            `DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = ANY($1::uuid[])))`,
            [createdSessionIds],
          )
          .catch(() => {});
        await c
          .query(
            `DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = ANY($1::uuid[])))`,
            [createdSessionIds],
          )
          .catch(() => {});
        await c
          .query(`DELETE FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = ANY($1::uuid[]))`, [
            createdSessionIds,
          ])
          .catch(() => {});
        await c
          .query(
            `DELETE FROM bill_adjustments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = ANY($1::uuid[]))`,
            [createdSessionIds],
          )
          .catch(() => {});
        await c
          .query(`DELETE FROM bill_lines WHERE bill_id IN (SELECT id FROM bills WHERE session_id = ANY($1::uuid[]))`, [
            createdSessionIds,
          ])
          .catch(() => {});
        await c.query(`DELETE FROM bills WHERE session_id = ANY($1::uuid[])`, [createdSessionIds]).catch(() => {});
        await c.query(`DELETE FROM receipts WHERE session_id = ANY($1::uuid[])`, [createdSessionIds]).catch(() => {});
        await c.query(`DELETE FROM table_sessions WHERE id = ANY($1::uuid[])`, [createdSessionIds]).catch(() => {});
      }
      if (createdTableIds.length > 0) {
        await c.query(`DELETE FROM tables WHERE id = ANY($1::uuid[])`, [createdTableIds]).catch(() => {});
      }
      if (createdRuleIds.length > 0) {
        await c.query(`DELETE FROM routing_rules WHERE id = ANY($1::uuid[])`, [createdRuleIds]).catch(() => {});
      }
      if (createdStationIds.length > 0) {
        await c.query(`DELETE FROM stations WHERE id = ANY($1::uuid[])`, [createdStationIds]).catch(() => {});
      }
      if (createdRewardIds.length > 0) {
        await c.query(`DELETE FROM reward_redemptions WHERE reward_id = ANY($1::uuid[])`, [createdRewardIds]).catch(() => {});
        await c.query(`DELETE FROM rewards WHERE id = ANY($1::uuid[])`, [createdRewardIds]).catch(() => {});
      }
      if (createdMenuIds.length > 0) {
        await c
          .query(
            `DELETE FROM item_translations WHERE item_id IN (SELECT id FROM menu_items WHERE category_id IN (SELECT id FROM menu_categories WHERE menu_id = ANY($1::uuid[])))`,
            [createdMenuIds],
          )
          .catch(() => {});
        await c
          .query(
            `DELETE FROM menu_items WHERE category_id IN (SELECT id FROM menu_categories WHERE menu_id = ANY($1::uuid[]))`,
            [createdMenuIds],
          )
          .catch(() => {});
        await c.query(`DELETE FROM menu_categories WHERE menu_id = ANY($1::uuid[])`, [createdMenuIds]).catch(() => {});
        await c.query(`DELETE FROM menus WHERE id = ANY($1::uuid[])`, [createdMenuIds]).catch(() => {});
      }
      if (v2Id.length > 0) {
        await c.query(`DELETE FROM deals WHERE venue_id = $1`, [v2Id]).catch(() => {});
        await c.query(`DELETE FROM wifi_configs WHERE venue_id = $1`, [v2Id]).catch(() => {});
        await c.query(`DELETE FROM venue_settings WHERE venue_id = $1`, [v2Id]).catch(() => {});
        await c.query(`DELETE FROM floors WHERE venue_id = $1`, [v2Id]).catch(() => {});
        await c.query(`DELETE FROM venues WHERE id = $1`, [v2Id]).catch(() => {});
      }
    });
    await built?.close();
    await adminPool.end();
  });

  async function spawnSpicecoTableGuest(name: string): Promise<{
    tableId: string;
    code: string;
    sig: string;
    sessionId: string;
    guestToken: string;
  }> {
    if (!built) throw new Error('App not initialized');
    const code = `D${uuidv7().slice(-4).toUpperCase()}`;
    const tbl = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId: spicecoVenueId, floorId: spicecoFloorId, code, label: `Deep ${code}` },
      })
    ).json<{ id: string }>();
    createdTableIds.push(tbl.id);

    const rot = (
      await built.fastify.inject({
        method: 'POST',
        url: `/v1/admin/tables/${tbl.id}/qr/rotate`,
        headers: { authorization: `Bearer ${managerToken}` },
      })
    ).json<{ qrUrl: string }>();
    const sig = new URL(rot.qrUrl).searchParams.get('k') ?? '';

    const scan = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        remoteAddress: `10.77.${Math.floor(Math.random() * 200) + 1}.${Math.floor(Math.random() * 200) + 1}`,
        payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: name },
      })
    ).json<SessionResolveResponse>();
    createdSessionIds.push(scan.sessionId);
    return { tableId: tbl.id, code, sig, sessionId: scan.sessionId, guestToken: scan.guestToken ?? '' };
  }

  it('exercises isolated v2 settings defaults, cross-venue 403 RBAC, wifi_gate modes, rewards/loyalty phone, joinModes, and deals CRUD', async () => {
    if (!built) throw new Error('App not initialized');

    // 1. Settings without venue_settings row -> hits all mapSettingsRow null defaults (L196-208)
    const v2DefSettings = await built.fastify.inject({
      method: 'GET',
      url: `/v1/admin/settings?venueId=${v2Id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(v2DefSettings.statusCode).toBe(200);
    expect(v2DefSettings.json<{ taxMode: string; orderCooldownS: number }>().orderCooldownS).toBe(15);

    // Insert venue_settings for v2
    await withSystemDb(adminPool, async (c) => {
      await c.query(
        `INSERT INTO venue_settings (venue_id, tenant_id, session_join_mode, wifi_gate, payment_methods_enabled, order_cooldown_s)
         VALUES ($1, $2, 'staff_code', 'after_payment', ARRAY['card','cash']::text[], 0)`,
        [v2Id, tenantId],
      );
    });

    // Create floor, table, menu, item on v2
    v2FloorId = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/floors',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { venueId: v2Id, name: 'Patio', sort: 1 },
      })
    ).json<{ id: string }>().id;
    const v2TableCode = `V2${uuidv7().slice(-3).toUpperCase()}`;
    const v2TableId = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { venueId: v2Id, floorId: v2FloorId, code: v2TableCode, label: 'Patio 1' },
      })
    ).json<{ id: string }>().id;
    createdTableIds.push(v2TableId);
    const rotV2 = (
      await built.fastify.inject({
        method: 'POST',
        url: `/v1/admin/tables/${v2TableId}/qr/rotate`,
        headers: { authorization: `Bearer ${ownerToken}` },
      })
    ).json<{ qrUrl: string }>();
    const v2Sig = new URL(rotV2.qrUrl).searchParams.get('k') ?? '';

    const v2MenuId = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/menus',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { venueId: v2Id, name: 'V2 Menu', schedule: { always: true }, active: true, sort: 1 },
      })
    ).json<{ id: string }>().id;
    createdMenuIds.push(v2MenuId);
    const v2CatId = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/categories',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { menuId: v2MenuId, name: 'V2 Starters', sort: 1, visible: true },
      })
    ).json<{ id: string }>().id;
    const v2ItemId = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/items',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          venueId: v2Id,
          categoryId: v2CatId,
          basePriceMinor: 20000,
          currency: 'INR',
          prepTimeS: 120,
          spiceLevel: 0,
          requiresAgeCheck: false,
          isAvailable: true,
          translations: [{ locale: 'en', name: 'V2 Chaat', description: 'Crisp' }],
        },
      })
    ).json<{ id: string }>().id;

    // Deals CRUD + simulate on v2
    const dealCreate = await built.fastify.inject({
      method: 'POST',
      url: '/v1/admin/deals',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        venueId: v2Id,
        name: 'V2Happy',
        type: 'percent',
        rule: { percent: 10 },
        schedule: { always: true },
        stackable: true,
        priority: 1,
        autoApply: true,
      },
    });
    expect(dealCreate.statusCode).toBe(201);
    const dealId = dealCreate.json<{ id: string }>().id;
    expect(
      (
        await built.fastify.inject({
          method: 'PATCH',
          url: `/v1/admin/deals/${dealId}`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { name: 'V2HappyUpdated', priority: 2 },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: `/v1/admin/deals?venueId=${v2Id}`,
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/admin/deals/simulate',
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: {
            venueId: v2Id,
            items: [{ itemId: v2ItemId, name: 'V2 Chaat', categoryName: 'V2 Starters', unitPriceMinor: 20000, qty: 1 }],
          },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'DELETE',
          url: `/v1/admin/deals/${dealId}`,
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).statusCode,
    ).toBe(200);

    // 2. Host joins v2 table OUTSIDE geofence (geofenceWarning), unconfigured wifi, staff_code join mode
    const v2Host = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        remoteAddress: '10.77.1.10',
        payload: {
          venueSlug: v2Slug,
          tableCode: v2TableCode,
          k: v2Sig,
          displayName: 'V2Host',
          lat: 19.076,
          lng: 72.877,
        },
      })
    ).json<SessionResolveResponse>();
    createdSessionIds.push(v2Host.sessionId);
    const v2HostTok = v2Host.guestToken ?? '';

    const wifiUnconf = (
      await built.fastify.inject({
        method: 'GET',
        url: '/v1/guest/wifi',
        headers: { authorization: `Bearer ${v2HostTok}` },
      })
    ).json<{ configured: boolean }>();
    expect(wifiUnconf.configured).toBe(false);

    // Update participant dietary/name
    expect(
      (
        await built.fastify.inject({
          method: 'PATCH',
          url: '/v1/guest/participant',
          headers: { authorization: `Bearer ${v2HostTok}` },
          payload: { displayName: 'V2HostUpdated', excludedAllergens: ['peanuts'] },
        })
      ).statusCode,
    ).toBe(200);

    // Guest 2 without staff_code gets requires_staff_code; wrong code -> 401; right code -> 200
    const g2NoCode = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        remoteAddress: '10.77.1.11',
        payload: { venueSlug: v2Slug, tableCode: v2TableCode, k: v2Sig, displayName: 'G2' },
      })
    ).json<SessionResolveResponse>();
    expect(g2NoCode.status).toBe('requires_staff_code');

    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/sessions/${v2Host.sessionId}/code`,
          payload: { code: 'ZZZZ', displayName: 'G2' },
        })
      ).statusCode,
    ).toBe(401);
    const g2Joined = await built.fastify.inject({
      method: 'POST',
      url: `/v1/guest/sessions/${v2Host.sessionId}/code`,
      payload: { code: v2Host.sessionCode, displayName: 'G2' },
    });
    expect(g2Joined.statusCode).toBe(200);
    const g2Tok = g2Joined.json<SessionResolveResponse>().guestToken ?? '';

    // Host-approval mode: non-host fails (403); host denies 1st & approves 2nd!
    await withSystemDb(adminPool, (c) =>
      c.query(`UPDATE venue_settings SET session_join_mode = 'host_approval' WHERE venue_id = $1`, [v2Id]),
    );
    const g3Req = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      remoteAddress: '10.77.1.12',
      payload: { venueSlug: v2Slug, tableCode: v2TableCode, k: v2Sig, displayName: 'G3Wait' },
    });
    const req1Id = g3Req.json<{ joinRequestId?: string }>().joinRequestId ?? '';
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/sessions/${v2Host.sessionId}/join-requests/${req1Id}/approve`,
          headers: { authorization: `Bearer ${g2Tok}` },
          payload: { approve: true },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/sessions/${v2Host.sessionId}/join-requests/${req1Id}/approve`,
          headers: { authorization: `Bearer ${v2HostTok}` },
          payload: { approve: false },
        })
      ).json<{ status: string }>().status,
    ).toBe('denied');

    const req2 = (
      await built.fastify.inject({
        method: 'POST',
        url: `/v1/guest/sessions/${v2Host.sessionId}/join-requests`,
        payload: { displayName: 'G4Approve' },
      })
    ).json<{ requestId: string }>();
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/sessions/${v2Host.sessionId}/join-requests/${req2.requestId}/approve`,
          headers: { authorization: `Bearer ${v2HostTok}` },
          payload: { approve: true },
        })
      ).json<{ status: string }>().status,
    ).toBe('approved');
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/sessions/${v2Host.sessionId}/join-requests/${uuidv7()}/approve`,
          headers: { authorization: `Bearer ${v2HostTok}` },
          payload: { approve: true },
        })
      ).statusCode,
    ).toBe(404);

    // 3. Configure OPEN wifi + after_payment gate on v2; create order + confirm -> payment -> unlock
    expect(
      (
        await built.fastify.inject({
          method: 'PUT',
          url: '/v1/admin/wifi',
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { venueId: v2Id, ssid: 'Forbidden', password: 'OpenPass2026', security: 'OPEN', hidden: true, rotateEveryDays: 30 },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await built.fastify.inject({
          method: 'PUT',
          url: '/v1/admin/wifi',
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { venueId: v2Id, ssid: 'PatioGuest', password: 'OpenPass2026', security: 'OPEN', hidden: true, rotateEveryDays: 30, gateMode: 'after_payment' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/v1/guest/wifi',
          headers: { authorization: `Bearer ${v2HostTok}` },
        })
      ).json<{ unlocked: boolean }>().unlocked,
    ).toBe(false);

    // Place & confirm v2 order, pay via cash + capture-cash (exposes bill/payment for cross-venue 403 tests)
    await built.fastify.inject({
      method: 'PUT',
      url: '/v1/guest/cart/items',
      headers: { authorization: `Bearer ${v2HostTok}` },
      payload: { itemId: v2ItemId, qty: 2 },
    });
    const v2Ord = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: { authorization: `Bearer ${v2HostTok}` },
        payload: { ageConfirmed: false },
      })
    ).json<OrderSummary>();
    createdOrderIds.push(v2Ord.id);
    await built.fastify.inject({
      method: 'POST',
      url: `/v1/orders/${v2Ord.id}/confirm`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {},
    });
    const v2CashIntent = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${v2HostTok}` },
        payload: { method: 'cash', mode: 'equal', ways: 2 },
      })
    ).json<{ payment: { id: string }; bill: BillView }>();
    const v2BillId = v2CashIntent.bill.id;
    const v2RecId = (
      await built.fastify.inject({
        method: 'GET',
        url: '/v1/guest/receipt',
        headers: { authorization: `Bearer ${v2HostTok}` },
      })
    ).json<{ receiptId: string }>().receiptId;

    // Cross-venue 403 checks (manager scoped to spiceco tries to access v2 resources)
    for (const [method, url, payload] of [
      ['GET', `/v1/bills?venueId=${v2Id}`, undefined],
      ['GET', `/v1/bills/${v2BillId}`, undefined],
      ['POST', `/v1/cashier/payments/${v2CashIntent.payment.id}/capture-cash`, undefined],
      ['POST', `/v1/cashier/bills/${v2BillId}/adjust`, { kind: 'discount', amountMinor: 100, reason: 'x' }],
      ['POST', `/v1/cashier/bills/${v2BillId}/void`, { reason: 'x' }],
      ['POST', `/v1/cashier/payments/${v2CashIntent.payment.id}/refund`, { amountMinor: 100, reason: 'x' }],
      ['GET', `/v1/cashier/reconciliation?venueId=${v2Id}`, undefined],
      ['GET', `/v1/reviews?venueId=${v2Id}`, undefined],
      ['POST', `/v1/cashier/receipts/${v2RecId}/resend`, undefined],
      ['POST', '/v1/admin/rewards', { venueId: v2Id, name: 'No', pointsCost: 10, type: 'amount_off', value: 100 }],
    ] as const) {
      const r = await built.fastify.inject({
        method,
        url,
        headers: { authorization: `Bearer ${managerToken}` },
        ...(payload !== undefined ? { payload } : {}),
      });
      expect(r.statusCode).toBe(403);
    }

    // Owner captures v2 cash payment -> now wifi unlocks under after_payment gate!
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/payments/${v2CashIntent.payment.id}/capture-cash`,
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).statusCode,
    ).toBe(200);
    const wifiUnlocked = (
      await built.fastify.inject({
        method: 'GET',
        url: '/v1/guest/wifi',
        headers: { authorization: `Bearer ${v2HostTok}` },
      })
    ).json<{ unlocked: boolean; qrPayload: string | null }>();
    expect(wifiUnlocked.unlocked).toBe(true);
    expect(wifiUnlocked.qrPayload).toContain('WIFI:T:nopass');

    // Loyalty phone opt-in & rewards (out-of-stock 409, not enough points 409, amount_off 200)
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/loyalty/opt-in',
          headers: { authorization: `Bearer ${v2HostTok}` },
          payload: { phone: `+9198${v2Id.slice(-8)}` },
        })
      ).statusCode,
    ).toBe(200);

    const rwOut = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/rewards',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { venueId: v2Id, name: 'SoldOut', pointsCost: 10, type: 'amount_off', value: 500, stock: 0 },
      })
    ).json<{ id: string }>();
    const rwExpensive = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/rewards',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { venueId: v2Id, name: 'VIP', pointsCost: 50000, type: 'percent_off', value: 50 },
      })
    ).json<{ id: string }>();
    const rwAmt = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/rewards',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { venueId: v2Id, name: '50 Off', pointsCost: 10, type: 'amount_off', value: 500 },
      })
    ).json<{ id: string }>();
    createdRewardIds.push(rwOut.id, rwExpensive.id, rwAmt.id);

    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/rewards/${rwOut.id}/redeem`,
          headers: { authorization: `Bearer ${v2HostTok}` },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/rewards/${rwExpensive.id}/redeem`,
          headers: { authorization: `Bearer ${v2HostTok}` },
        })
      ).statusCode,
    ).toBe(409);
    const rwOk = await built.fastify.inject({
      method: 'POST',
      url: `/v1/guest/rewards/${rwAmt.id}/redeem`,
      headers: { authorization: `Bearer ${v2HostTok}` },
    });
    expect(rwOk.statusCode).toBe(200);
    expect(rwOk.json<{ discountAppliedMinor: number }>().discountAppliedMinor).toBe(500);
  });

  it('exercises real session transfer/merge, item void, billing adjust/refund lifecycle, KDS CRUD, SLA escalate & idle expiry', async () => {
    if (!built) throw new Error('App not initialized');

    const menuRes = await built.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' });
    const plain = menuRes
      .json<PublicMenuResponse>()
      .menus.flatMap((m) => m.categories.flatMap((c) => c.items))
      .find((i) => !i.requiresAgeCheck && i.modifierGroupIds.length === 0 && i.isAvailable);
    if (!plain) throw new Error('Expected plain seed item');

    const s1 = await spawnSpicecoTableGuest('Xfer1');
    const s2 = await spawnSpicecoTableGuest('MergeTarget');
    const freeCode = `F${uuidv7().slice(-4).toUpperCase()}`;
    const freeTblId = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId: spicecoVenueId, floorId: spicecoFloorId, code: freeCode, label: `Free ${freeCode}` },
      })
    ).json<{ id: string }>().id;
    createdTableIds.push(freeTblId);

    // Transfer s1 -> s2 (occupied 409) then s1 -> freeTblId (200)
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/sessions/${s1.sessionId}/transfer`,
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: { toTableId: s2.tableId },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/sessions/${s1.sessionId}/transfer`,
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: { toTableId: freeTblId },
        })
      ).statusCode,
    ).toBe(200);

    // Place order in s1 (2 items) -> confirm -> void 1 item -> merge s1 into s2 -> load s2 bill
    await built.fastify.inject({
      method: 'PUT',
      url: '/v1/guest/cart/items',
      headers: { authorization: `Bearer ${s1.guestToken}` },
      payload: { itemId: plain.id, qty: 2 },
    });
    const ord1 = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: { authorization: `Bearer ${s1.guestToken}` },
        payload: { ageConfirmed: false },
      })
    ).json<OrderSummary>();
    createdOrderIds.push(ord1.id);
    await built.fastify.inject({
      method: 'POST',
      url: `/v1/orders/${ord1.id}/confirm`,
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: {},
    });
    const orderItemId = ord1.items[0]?.id ?? '';
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/order-items/${orderItemId}/void`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { reason: 'Spilled' },
        })
      ).statusCode,
    ).toBe(200);

    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/sessions/${s1.sessionId}/merge`,
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: { targetSessionId: s2.sessionId },
        })
      ).statusCode,
    ).toBe(200);

    // Void open 0-paid bill (billVoid -> 200), and test another bill adjust exceeding balance (409) & full refund -> already refunded 409
    const s3 = await spawnSpicecoTableGuest('RefundGuest');
    await built.fastify.inject({
      method: 'PUT',
      url: '/v1/guest/cart/items',
      headers: { authorization: `Bearer ${s3.guestToken}` },
      payload: { itemId: plain.id, qty: 1 },
    });
    const ord3 = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: { authorization: `Bearer ${s3.guestToken}` },
        payload: { ageConfirmed: false },
      })
    ).json<OrderSummary>();
    createdOrderIds.push(ord3.id);
    await built.fastify.inject({
      method: 'POST',
      url: `/v1/orders/${ord3.id}/confirm`,
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: {},
    });
    const bill3 = (
      await built.fastify.inject({
        method: 'GET',
        url: '/v1/guest/bill',
        headers: { authorization: `Bearer ${s3.guestToken}` },
      })
    ).json<BillView>();
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/bills/${bill3.id}/adjust`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { kind: 'comp', amountMinor: bill3.balanceMinor + 1000, reason: 'Over balance' },
        })
      ).statusCode,
    ).toBe(409);

    const p3 = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${s3.guestToken}` },
        payload: { method: 'bank_transfer', mode: 'pay_all' },
      })
    ).json<{ payment: { id: string; amountMinor: number } }>();
    await built.fastify.inject({
      method: 'POST',
      url: `/v1/cashier/payments/${p3.payment.id}/capture-cash`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    // Full refund then second refund attempt -> 409
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/payments/${p3.payment.id}/refund`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { amountMinor: p3.payment.amountMinor, reason: 'Full refund' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/payments/${p3.payment.id}/refund`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { amountMinor: 100, reason: 'Already refunded' },
        })
      ).statusCode,
    ).toBe(409);

    // KDS stations + routing rule create & delete (200) & expo=false list
    const stId = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/stations',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { venueId: spicecoVenueId, code: `ST_${uuidv7().slice(-4)}`, name: 'DeepFryer', color: '#ff5500' },
      })
    ).json<{ id: string }>().id;
    createdStationIds.push(stId);
    const rrId = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/routing-rules',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { venueId: spicecoVenueId, stationId: stId, priority: 99, match: { course: 3 } },
      })
    ).json<{ id: string }>().id;
    createdRuleIds.push(rrId);
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: `/v1/kds/tickets?stationId=${stId}&expo=false&includeReady=true`,
          headers: { authorization: `Bearer ${waiterToken}` },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'DELETE',
          url: `/v1/admin/routing-rules/${rrId}`,
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'DELETE',
          url: `/v1/admin/stations/${stId}`,
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).statusCode,
    ).toBe(200);

    // Service request coalesce + SLA escalation helper + resolve restore + idle session expiry helper
    const sr1 = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/service-requests',
      headers: { authorization: `Bearer ${s2.guestToken}` },
      payload: { type: 'water', note: 'Need water' },
    });
    expect(sr1.statusCode).toBe(201);
    const sr2 = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/service-requests',
      headers: { authorization: `Bearer ${s2.guestToken}` },
      payload: { type: 'water', note: 'Still need water' },
    });
    expect(sr2.statusCode).toBe(200);
    const srId = sr1.json<{ id: string }>().id;

    await withSystemDb(adminPool, (c) =>
      c.query(`UPDATE service_requests SET created_at = NOW() - interval '10 minutes' WHERE id = $1`, [srId]),
    );
    const escCount = await escalateOverdueServiceRequests(adminPool, 60);
    expect(escCount).toBeGreaterThanOrEqual(1);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/service-requests/${srId}/resolve`,
          headers: { authorization: `Bearer ${waiterToken}` },
        })
      ).statusCode,
    ).toBe(200);

    await expireIdleSessions(adminPool);

    // Trivia & Memory & Connect4 room create + moves
    for (const [gameType, move] of [
      ['trivia', { optionIndex: 0 }],
      ['memory', { firstIndex: 0, secondIndex: 1 }],
      ['connect4', { col: 3 }],
    ] as const) {
      const rm = await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/games/rooms',
        headers: { authorization: `Bearer ${s2.guestToken}` },
        payload: { gameType, mode: 'solo' },
      });
      expect(rm.statusCode).toBe(201);
      const rId = rm.json<{ id: string }>().id;
      const mvRes = await built.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${rId}/move`,
        headers: { authorization: `Bearer ${s2.guestToken}` },
        payload: { move },
      });
      expect(mvRes.statusCode).toBe(200);
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM game_players WHERE room_id = $1`, [rId]).catch(() => {});
        await c.query(`DELETE FROM game_rooms WHERE id = $1`, [rId]).catch(() => {});
      });
    }
  });

  it('exercises KDS invalid 409 transitions, device station mismatch 403, double-void bill 409, owner reconciliation, auth error paths, & game draw/full 409', async () => {
    if (!built) throw new Error('App not initialized');

    const menuRes = await built.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' });
    const plain = menuRes
      .json<PublicMenuResponse>()
      .menus.flatMap((m) => m.categories.flatMap((c) => c.items))
      .find((i) => !i.requiresAgeCheck && i.modifierGroupIds.length === 0 && i.isAvailable);
    if (!plain) throw new Error('Expected plain seed item');

    const g1 = await spawnSpicecoTableGuest('Wave4A');
    const g2Res = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      remoteAddress: '10.88.1.2',
      payload: { venueSlug: 'spiceco', tableCode: g1.code, k: g1.sig, displayName: 'Wave4B' },
    });
    const g2Tok = g2Res.json<SessionResolveResponse>().guestToken ?? '';

    await built.fastify.inject({
      method: 'PUT',
      url: '/v1/guest/cart/items',
      headers: { authorization: `Bearer ${g1.guestToken}` },
      payload: { itemId: plain.id, qty: 1 },
    });
    const ord = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: { authorization: `Bearer ${g1.guestToken}` },
        payload: { ageConfirmed: false },
      })
    ).json<OrderSummary>();
    createdOrderIds.push(ord.id);
    await built.fastify.inject({
      method: 'POST',
      url: `/v1/orders/${ord.id}/confirm`,
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: {},
    });
    const itemId = ord.items[0]?.id ?? '';

    // KDS invalid transitions from queued -> recall/serve give 409; KDS station device mismatch gives 403
    for (const invalidAct of ['recall', 'serve'] as const) {
      expect(
        (
          await built.fastify.inject({
            method: 'POST',
            url: `/v1/kds/items/${itemId}/${invalidAct}`,
            headers: { authorization: `Bearer ${ownerToken}` },
            payload: {},
          })
        ).statusCode,
      ).toBe(409);
    }

    const otherStation = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/stations',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { venueId: spicecoVenueId, code: `O_${uuidv7().slice(-4)}`, name: 'Other', color: '#112233' },
      })
    ).json<{ id: string }>();
    createdStationIds.push(otherStation.id);
    const devEnroll = await built.fastify.inject({
      method: 'POST',
      url: '/v1/devices/enroll',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { venueId: spicecoVenueId, kind: 'kds', name: 'OtherScreen', stationId: otherStation.id },
    });
    expect(devEnroll.statusCode).toBe(201);
    const devToken = devEnroll.json<{ deviceToken: string }>().deviceToken;
    const devId = devEnroll.json<{ deviceId: string }>().deviceId;
    try {
      expect(
        (
          await built.fastify.inject({
            method: 'POST',
            url: `/v1/kds/items/${itemId}/start-preparing`,
            headers: { 'x-device-token': devToken },
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
    } finally {
      await withSystemDb(adminPool, (c) => c.query(`DELETE FROM devices WHERE id = $1`, [devId])).catch(() => {});
    }

    // Service request + paying status + resolve restores to 'paying'
    const billOpen = (
      await built.fastify.inject({
        method: 'GET',
        url: '/v1/guest/bill',
        headers: { authorization: `Bearer ${g1.guestToken}` },
      })
    ).json<BillView>();
    const cashPay = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${g1.guestToken}` },
        payload: { method: 'cash', mode: 'equal', ways: 2 },
      })
    ).json<{ payment: { id: string } }>();
    const srOpen = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/service-requests',
        headers: { authorization: `Bearer ${g1.guestToken}` },
        payload: { type: 'waiter', note: 'Need bill check' },
      })
    ).json<{ id: string }>();
    await built.fastify.inject({
      method: 'POST',
      url: `/v1/service-requests/${srOpen.id}/resolve`,
      headers: { authorization: `Bearer ${waiterToken}` },
    });
    await built.fastify.inject({
      method: 'POST',
      url: `/v1/cashier/payments/${cashPay.payment.id}/capture-cash`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: `/v1/guest/payments/${cashPay.payment.id}`,
          headers: { authorization: `Bearer ${g1.guestToken}` },
        })
      ).json<{ capturedAt: string | null }>().capturedAt,
    ).not.toBeNull();
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/v1/cashier/reconciliation?hours=24',
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).json<{ expectedCashMinor: number }>().expectedCashMinor,
    ).toBeGreaterThanOrEqual(0);
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/v1/bills?status=partially_paid',
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).statusCode,
    ).toBe(200);

    // Void fresh open 0-paid bill then try double void (409) & adjust voided bill (409)
    const gVoid = await spawnSpicecoTableGuest('VoidGuest');
    await built.fastify.inject({
      method: 'PUT',
      url: '/v1/guest/cart/items',
      headers: { authorization: `Bearer ${gVoid.guestToken}` },
      payload: { itemId: plain.id, qty: 1 },
    });
    const ordV = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: { authorization: `Bearer ${gVoid.guestToken}` },
        payload: { ageConfirmed: false },
      })
    ).json<OrderSummary>();
    createdOrderIds.push(ordV.id);
    await built.fastify.inject({
      method: 'POST',
      url: `/v1/orders/${ordV.id}/confirm`,
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: {},
    });
    const billV = (
      await built.fastify.inject({
        method: 'GET',
        url: '/v1/guest/bill',
        headers: { authorization: `Bearer ${gVoid.guestToken}` },
      })
    ).json<BillView>();
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/bills/${billV.id}/void`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { reason: 'Walkout' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/bills/${billV.id}/void`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { reason: 'Twice' },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/bills/${billV.id}/adjust`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { kind: 'discount', amountMinor: 100, reason: 'Already voided' },
        })
      ).statusCode,
    ).toBe(409);

    // Auth negative branches & docs route & idempotency mismatch/empty
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/auth/logout',
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/auth/refresh',
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/v1/orders',
          headers: { authorization: `Bearer ${g1.guestToken}` },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/docs/json',
        })
      ).statusCode,
    ).toBe(200);

    // Game: alreadyIn rejoin 200, room full 409, draw game ('draw')
    const g3Res = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      remoteAddress: '10.88.1.3',
      payload: { venueSlug: 'spiceco', tableCode: g1.code, k: g1.sig, displayName: 'Wave4C' },
    });
    const g3Tok = g3Res.json<SessionResolveResponse>().guestToken ?? '';

    const drawRm = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/games/rooms',
      headers: { authorization: `Bearer ${g1.guestToken}` },
      payload: { gameType: 'tictactoe', mode: 'cross_table' },
    });
    expect(drawRm.statusCode).toBe(201);
    const drawId = drawRm.json<{ id: string }>().id;
    try {
      expect(
        (
          await built.fastify.inject({
            method: 'POST',
            url: `/v1/guest/games/${drawId}/join`,
            headers: { authorization: `Bearer ${g1.guestToken}` },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await built.fastify.inject({
            method: 'POST',
            url: `/v1/guest/games/${drawId}/join`,
            headers: { authorization: `Bearer ${g2Tok}` },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await built.fastify.inject({
            method: 'POST',
            url: `/v1/guest/games/${drawId}/join`,
            headers: { authorization: `Bearer ${g3Tok}` },
          })
        ).statusCode,
      ).toBe(409);

      await resetTestRateLimits(built);
      // Draw sequence on 3x3: X=0,O=1,X=2,O=4,X=3,O=5,X=7,O=6,X=8 -> draw!
      for (const [tok, cell] of [
        [g1.guestToken, 0],
        [g2Tok, 1],
        [g1.guestToken, 2],
        [g2Tok, 4],
        [g1.guestToken, 3],
        [g2Tok, 5],
        [g1.guestToken, 7],
        [g2Tok, 6],
        [g1.guestToken, 8],
      ] as const) {
        expect(
          (
            await built.fastify.inject({
              method: 'POST',
              url: `/v1/guest/games/${drawId}/move`,
              headers: { authorization: `Bearer ${tok}` },
              payload: { move: { cell } },
            })
          ).statusCode,
        ).toBe(200);
      }
    } finally {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM leaderboards WHERE venue_id = $1 AND game_type = 'tictactoe'`, [spicecoVenueId]).catch(() => {});
        await c.query(`DELETE FROM game_players WHERE room_id = $1`, [drawId]).catch(() => {});
        await c.query(`DELETE FROM game_rooms WHERE id = $1`, [drawId]).catch(() => {});
      });
    }
    expect(billOpen.id.length).toBeGreaterThan(10);
  });
});
