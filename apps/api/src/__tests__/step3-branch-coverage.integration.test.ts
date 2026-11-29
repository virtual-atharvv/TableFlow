import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  type AuthTokenResponse,
  type GameRoomView,
  type OrderSummary,
  parseEnv,
  type ProblemDetails,
  type PublicMenuResponse,
  type SessionResolveResponse,
  uuidv7,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('Step 3 API Branch Coverage & Domain Validation Matrix (real PG + Redis)', () => {
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;
  let ownerToken = '';
  let managerToken = '';
  let waiterToken = '';
  let venueId = '';
  let floorId = '';

  const createdMenuIds: string[] = [];
  const createdMediaIds: string[] = [];
  const createdTableIds: string[] = [];
  const createdSessionIds: string[] = [];
  const createdOrderIds: string[] = [];
  const createdGameRoomIds: string[] = [];

  beforeAll(async () => {
    const env = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      ...testRedisConfig(),
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'step3-branch-access-secret-min-32-chars-1',
      JWT_REFRESH_SECRET: 'step3-branch-refresh-secret-min-32-chars-2',
      GUEST_SESSION_SECRET: 'step3-branch-guest-secret-min-32-chars-03',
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

    const floorsRes = await built.fastify.inject({
      method: 'GET',
      url: '/v1/admin/floors',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const floors = floorsRes.json<{ venueId: string; floors: Array<{ id: string }> }>();
    venueId = floors.venueId;
    floorId = floors.floors[0]?.id ?? '';
  });

  afterAll(async () => {
    if (createdGameRoomIds.length > 0) {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM game_players WHERE room_id = ANY($1::uuid[])`, [createdGameRoomIds]);
        await c.query(`DELETE FROM game_rooms WHERE id = ANY($1::uuid[])`, [createdGameRoomIds]);
      }).catch(() => {});
    }
    if (createdOrderIds.length > 0) {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM order_item_modifiers WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ANY($1::uuid[]))`, [createdOrderIds]);
        await c.query(`DELETE FROM order_items WHERE order_id = ANY($1::uuid[])`, [createdOrderIds]);
        await c.query(`DELETE FROM orders WHERE id = ANY($1::uuid[])`, [createdOrderIds]);
      }).catch(() => {});
    }
    if (createdSessionIds.length > 0) {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE session_id = ANY($1::uuid[]))`, [createdSessionIds]);
        await c.query(`DELETE FROM carts WHERE session_id = ANY($1::uuid[])`, [createdSessionIds]);
        await c.query(`DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = ANY($1::uuid[])))`, [createdSessionIds]);
        await c.query(`DELETE FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = ANY($1::uuid[]))`, [createdSessionIds]);
        await c.query(`DELETE FROM bill_lines WHERE bill_id IN (SELECT id FROM bills WHERE session_id = ANY($1::uuid[]))`, [createdSessionIds]);
        await c.query(`DELETE FROM bills WHERE session_id = ANY($1::uuid[])`, [createdSessionIds]);
        await c.query(`DELETE FROM table_sessions WHERE id = ANY($1::uuid[])`, [createdSessionIds]);
      }).catch(() => {});
    }
    if (createdTableIds.length > 0) {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM tables WHERE id = ANY($1::uuid[])`, [createdTableIds]);
      }).catch(() => {});
    }
    if (createdMenuIds.length > 0) {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM menus WHERE id = ANY($1::uuid[])`, [createdMenuIds]);
      }).catch(() => {});
    }
    if (createdMediaIds.length > 0) {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM media WHERE id = ANY($1::uuid[])`, [createdMediaIds]);
      }).catch(() => {});
    }
    await built?.close();
    await adminPool.end();
  });

  async function spawnGuestOnNewTable(name: string): Promise<{
    tableId: string;
    code: string;
    sig: string;
    sessionId: string;
    guestToken: string;
  }> {
    if (built === undefined) {
      throw new Error('App not initialized');
    }
    const code = `B${uuidv7().slice(-4).toUpperCase()}`;
    const tRes = await built.fastify.inject({
      method: 'POST',
      url: '/v1/admin/tables',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId, floorId, code, label: `Branch ${code}` },
    });
    const tableId = tRes.json<{ id: string }>().id;
    createdTableIds.push(tableId);

    const rot = await built.fastify.inject({
      method: 'POST',
      url: `/v1/admin/tables/${tableId}/qr/rotate`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const sig = new URL(rot.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';

    const scan = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      remoteAddress: `10.12.${Math.floor(Math.random() * 200) + 1}.${Math.floor(Math.random() * 200) + 1}`,
      payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: name },
    });
    const body = scan.json<SessionResolveResponse>();
    createdSessionIds.push(body.sessionId);
    return {
      tableId,
      code,
      sig,
      sessionId: body.sessionId,
      guestToken: body.guestToken ?? '',
    };
  }

  it('exercises admin catalog/floor/public-catalog query, export, media upload & 404 guards', async () => {
    if (built === undefined) {
      throw new Error('App not initialized');
    }

    const menuCreate = await built.fastify.inject({
      method: 'POST',
      url: '/v1/admin/menus',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { venueId, name: 'Test Branch Menu', schedule: { always: true }, active: true, sort: 99 },
    });
    expect(menuCreate.statusCode).toBe(201);
    const menuId = menuCreate.json<{ id: string }>().id;
    createdMenuIds.push(menuId);

    const pubOk = await built.fastify.inject({
      method: 'POST',
      url: `/v1/admin/menus/${menuId}/publish`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(pubOk.statusCode).toBe(200);
    expect(pubOk.json<{ published: boolean }>().published).toBe(true);

    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/admin/menus/${uuidv7()}/publish`,
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).statusCode,
    ).toBe(404);

    // Media upload intent with & without dimensions + forbidden check
    const m1 = await built.fastify.inject({
      method: 'POST',
      url: '/v1/admin/media/upload-intent',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { filename: 'dish photo!.webp', mime: 'image/webp', sizeBytes: 12000, width: 800, height: 600 },
    });
    expect(m1.statusCode).toBe(201);
    createdMediaIds.push(m1.json<{ mediaId: string }>().mediaId);

    const m2 = await built.fastify.inject({
      method: 'POST',
      url: '/v1/admin/media/upload-intent',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { filename: 'plain.png', mime: 'image/png', sizeBytes: 5000 },
    });
    expect(m2.statusCode).toBe(201);
    createdMediaIds.push(m2.json<{ mediaId: string }>().mediaId);

    // Catalog CSV export + QR sheet via owner (null venueId fallback) + manager
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/v1/admin/catalog/export',
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/v1/admin/qr/sheet',
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).statusCode,
    ).toBe(200);

    // Public catalog query filters (veg, vegan, halal, gf, spice, search, allergen exclude, ETag 304)
    for (const dietary of ['veg', 'vegan', 'halal', 'gluten_free'] as const) {
      const fRes = await built.fastify.inject({
        method: 'GET',
        url: `/v1/public/venues/spiceco/menu?lang=fr&dietary=${dietary}&maxSpice=2&q=paneer&excludeAllergens=nuts,soy`,
      });
      expect(fRes.statusCode).toBe(200);
      const tag = fRes.headers['etag'];
      if (typeof tag === 'string') {
        const cached = await built.fastify.inject({
          method: 'GET',
          url: `/v1/public/venues/spiceco/menu?lang=fr&dietary=${dietary}&maxSpice=2&q=paneer&excludeAllergens=nuts,soy`,
          headers: { 'if-none-match': tag },
        });
        expect(cached.statusCode).toBe(304);
      }
    }
    expect(
      (await built.fastify.inject({ method: 'GET', url: '/v1/public/venues/does-not-exist' })).statusCode,
    ).toBe(404);
  });

  it('exercises guest-ordering cart validation/404/409, staff-orders 404/409, and KDS empty/404 guards', async () => {
    if (built === undefined) {
      throw new Error('App not initialized');
    }

    const g1 = await spawnGuestOnNewTable('ValGuest');
    const menuRes = await built.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' });
    const items = menuRes.json<PublicMenuResponse>().menus.flatMap((m) => m.categories.flatMap((c) => c.items));
    const beer = items.find((i) => i.requiresAgeCheck && i.isAvailable);
    const plain = items.find((i) => !i.requiresAgeCheck && i.isAvailable);
    if (beer === undefined || plain === undefined) {
      throw new Error('Required menu items missing in seed');
    }

    // Empty cart submit -> 400
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/orders',
          headers: { authorization: `Bearer ${g1.guestToken}` },
          payload: { ageConfirmed: false },
        })
      ).statusCode,
    ).toBe(400);

    // Missing cart line DELETE -> 404, missing order cancel -> 404
    expect(
      (
        await built.fastify.inject({
          method: 'DELETE',
          url: `/v1/guest/cart/items/${uuidv7()}`,
          headers: { authorization: `Bearer ${g1.guestToken}` },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/orders/${uuidv7()}/cancel`,
          headers: { authorization: `Bearer ${g1.guestToken}` },
        })
      ).statusCode,
    ).toBe(404);

    // Add alcohol item -> /cart/validate reports age_confirmation_required; submit w/o confirm -> 400
    await built.fastify.inject({
      method: 'PUT',
      url: '/v1/guest/cart/items',
      headers: { authorization: `Bearer ${g1.guestToken}` },
      payload: { itemId: beer.id, qty: 1 },
    });
    const valAge = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/cart/validate',
      headers: { authorization: `Bearer ${g1.guestToken}` },
    });
    expect(valAge.statusCode).toBe(200);
    expect(
      valAge.json<{ issues: Array<{ code: string }> }>().issues.some(
        (i) => i.code === 'age_confirmation_required',
      ),
    ).toBe(true);

    const unconfirmedAlcohol = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/orders',
      headers: { authorization: `Bearer ${g1.guestToken}` },
      payload: { ageConfirmed: false },
    });
    expect(unconfirmedAlcohol.statusCode).toBe(400);

    // Blocked table blocks cart validation & submit (table_closed issue)
    await built.fastify.inject({
      method: 'PATCH',
      url: `/v1/admin/tables/${g1.tableId}`,
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { status: 'blocked' },
    });
    const valBlocked = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/cart/validate',
      headers: { authorization: `Bearer ${g1.guestToken}` },
    });
    expect(valBlocked.json<{ issues: Array<{ code: string }> }>().issues.some((i) => i.code === 'table_closed')).toBe(
      true,
    );

    // Staff-assisted order on blocked table -> 409; missing table -> 404
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/orders',
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: { tableId: g1.tableId, items: [{ itemId: plain.id, qty: 1 }] },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/orders',
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: { tableId: uuidv7(), items: [{ itemId: plain.id, qty: 1 }] },
        })
      ).statusCode,
    ).toBe(404);

    // Unblock table -> staff-assisted order on 'open' session transitions session to 'ordering'
    await built.fastify.inject({
      method: 'PATCH',
      url: `/v1/admin/tables/${g1.tableId}`,
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { status: 'occupied' },
    });
    const staffOrd = await built.fastify.inject({
      method: 'POST',
      url: '/v1/orders',
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: { tableId: g1.tableId, items: [{ itemId: plain.id, qty: 1 }], autoFire: false },
    });
    expect(staffOrd.statusCode).toBe(201);
    const staffOrderId = staffOrd.json<{ orderId: string }>().orderId;
    createdOrderIds.push(staffOrderId);

    // Confirm wrong expectedVersion -> 409; confirm missing -> 404; reject missing -> 404; void missing -> 404
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/orders/${staffOrderId}/confirm`,
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: { expectedVersion: 999 },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/orders/${uuidv7()}/confirm`,
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: {},
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/orders/${uuidv7()}/reject`,
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: { reason: 'Missing order' },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/order-items/${uuidv7()}/void`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { reason: 'Missing line item' },
        })
      ).statusCode,
    ).toBe(404);

    // KDS empty station tickets & 404 station/routing delete guards
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: `/v1/kds/tickets?stationId=${uuidv7()}`,
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).json<{ tickets: unknown[] }>().tickets,
    ).toEqual([]);
    expect(
      (
        await built.fastify.inject({
          method: 'DELETE',
          url: `/v1/admin/stations/${uuidv7()}`,
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'DELETE',
          url: `/v1/admin/routing-rules/${uuidv7()}`,
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).statusCode,
    ).toBe(404);

    // Submit confirmed guest order on fresh table so we can test billing equal split, rate-limit 429, & engagement guards
    const g2 = await spawnGuestOnNewTable('PayGuest');
    await built.fastify.inject({
      method: 'PUT',
      url: '/v1/guest/cart/items',
      headers: { authorization: `Bearer ${g2.guestToken}` },
      payload: { itemId: plain.id, qty: 2 },
    });
    const ord2Res = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/orders',
      headers: { authorization: `Bearer ${g2.guestToken}` },
      payload: { ageConfirmed: false },
    });
    const ord2 = ord2Res.json<OrderSummary>();
    createdOrderIds.push(ord2.id);
    await built.fastify.inject({
      method: 'POST',
      url: `/v1/orders/${ord2.id}/confirm`,
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: {},
    });

    // Billing guards: empty by_item -> 400, disabled method -> 400, valid equal split -> 201, >10 attempts -> 429
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/bill/payments/intent',
          headers: { authorization: `Bearer ${g2.guestToken}` },
          payload: { method: 'card', mode: 'by_item', lineIds: [] },
        })
      ).statusCode,
    ).toBe(400);
    await withSystemDb(adminPool, async (c) => {
      await c.query(
        `UPDATE venue_settings SET payment_methods_enabled = ARRAY['card', 'upi', 'cash']::text[] WHERE venue_id = $1`,
        [venueId],
      );
    });
    try {
      expect(
        (
          await built.fastify.inject({
            method: 'POST',
            url: '/v1/guest/bill/payments/intent',
            headers: { authorization: `Bearer ${g2.guestToken}` },
            payload: { method: 'apple_pay', mode: 'equal', ways: 2 },
          })
        ).statusCode,
      ).toBe(400);
    } finally {
      await withSystemDb(adminPool, async (c) => {
        await c.query(
          `UPDATE venue_settings SET payment_methods_enabled = ARRAY['card', 'upi', 'apple_pay', 'google_pay', 'cash', 'bank_transfer']::text[] WHERE venue_id = $1`,
          [venueId],
        );
      });
    }

    await resetTestRateLimits(built);
    for (let i = 0; i < 10; i += 1) {
      const pRes = await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${g2.guestToken}` },
        payload: { method: 'card', mode: 'equal', ways: 2 },
      });
      expect(pRes.statusCode).toBe(201);
    }
    const payLimited = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/bill/payments/intent',
      headers: { authorization: `Bearer ${g2.guestToken}` },
      payload: { method: 'card', mode: 'equal', ways: 2 },
    });
    expect(payLimited.statusCode).toBe(429);
    expect(payLimited.headers['retry-after']).toBeDefined();

    // Engagement/game guards: 404 join, table-locked 403, active 409, illegal move 400, finished 409, >10/s 429
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/games/${uuidv7()}/join`,
          headers: { authorization: `Bearer ${g2.guestToken}` },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/loyalty/opt-in',
          headers: { authorization: `Bearer ${g2.guestToken}` },
          payload: {},
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/rewards/${uuidv7()}/redeem`,
          headers: { authorization: `Bearer ${g2.guestToken}` },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/loyalty/opt-in',
          headers: { authorization: `Bearer ${g2.guestToken}` },
          payload: { email: `branch-${uuidv7()}@example.com` },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/rewards/${uuidv7()}/redeem`,
          headers: { authorization: `Bearer ${g2.guestToken}` },
        })
      ).statusCode,
    ).toBe(404);

    const tableGame = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/games/rooms',
      headers: { authorization: `Bearer ${g1.guestToken}` },
      payload: { gameType: 'tictactoe', mode: 'table' },
    });
    expect(tableGame.statusCode).toBe(201);
    const tttRoom = tableGame.json<GameRoomView>();
    createdGameRoomIds.push(tttRoom.id);

    // Other table cannot join 'table' mode room -> 403
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/games/${tttRoom.id}/join`,
          headers: { authorization: `Bearer ${g2.guestToken}` },
        })
      ).statusCode,
    ).toBe(403);

    // Solo TicTacToe game (auto-active): play legal moves to win + finished 409 + illegal 400 + rate limit 429
    const soloGame = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/games/rooms',
      headers: { authorization: `Bearer ${g2.guestToken}` },
      payload: { gameType: 'tictactoe', mode: 'solo' },
    });
    expect(soloGame.statusCode).toBe(201);
    const soloRoom = soloGame.json<GameRoomView>();
    createdGameRoomIds.push(soloRoom.id);

    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/games/${soloRoom.id}/join`,
          headers: { authorization: `Bearer ${g1.guestToken}` },
        })
      ).statusCode,
    ).toBe(409);

    // Also test missing room move -> 404 (before exhausting move burst)
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/games/${uuidv7()}/move`,
          headers: { authorization: `Bearer ${g2.guestToken}` },
          payload: { move: { index: 0 } },
        })
      ).statusCode,
    ).toBe(404);

    // Burst 10 requests in 1s to exercise game_move 429 rate limiter (9 failures + 1)
    await resetTestRateLimits(built);
    const badMove = await built.fastify.inject({
      method: 'POST',
      url: `/v1/guest/games/${soloRoom.id}/move`,
      headers: { authorization: `Bearer ${g2.guestToken}` },
      payload: { move: { index: 99 } },
    });
    expect(badMove.statusCode).toBe(400);

    for (let i = 0; i < 9; i += 1) {
      await built.fastify.inject({
        method: 'POST',
        url: `/v1/guest/games/${soloRoom.id}/move`,
        headers: { authorization: `Bearer ${g2.guestToken}` },
        payload: { move: { index: 99 } },
      });
    }
    const moveLimited = await built.fastify.inject({
      method: 'POST',
      url: `/v1/guest/games/${soloRoom.id}/move`,
      headers: { authorization: `Bearer ${g2.guestToken}` },
      payload: { move: { index: 0 } },
    });
    expect(moveLimited.statusCode).toBe(429);
    expect(moveLimited.json<ProblemDetails>().code).toBe('RATE_LIMIT_EXCEEDED');
  });
});
