import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  parseEnv,
  uuidv7,
  type AuthTokenResponse,
  type OrderSummary,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('Phase P3 Shared Cart, Server Pricing, Idempotency & Guest Orders (real Postgres)', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;
  let baseUrl = '';
  let managerToken = '';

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
      JWT_ACCESS_SECRET: 'p3-test-access-secret-minimum-32-chars-01',
      JWT_REFRESH_SECRET: 'p3-test-refresh-secret-minimum-32-chars-02',
      GUEST_SESSION_SECRET: 'p3-test-guest-secret-minimum-32-chars-03',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });
    built = await buildApp({ env });
    await resetTestRateLimits(built);
    baseUrl = await built.fastify.listen({ port: 0, host: '127.0.0.1' });

    const loginRes = await built.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'manager@spiceco.local', password: 'TableFlowDevPass123!' },
    });
    managerToken = loginRes.json<AuthTokenResponse>().accessToken;
  });

  afterAll(async () => {
    if (built !== undefined) {
      await built.close();
    }
    await pool.end();
    await adminPool.end();
  });

  async function createTempTableAndJoinTwoGuests() {
    const app = getApp();
    const floorsRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/floors',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const floors = floorsRes.json<{ venueId: string; floors: Array<{ id: string }> }>();
    const floorId = floors.floors[0]?.id ?? '';
    const code = `O${uuidv7().slice(-4).toUpperCase()}`;

    const tblRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/tables',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId: floors.venueId, floorId, code, label: `OrderTest ${code}` },
    });
    const tableId = tblRes.json<{ id: string }>().id;

    const rotRes = await app.fastify.inject({
      method: 'POST',
      url: `/v1/admin/tables/${tableId}/qr/rotate`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const sig = new URL(rotRes.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';

    const g1 = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      remoteAddress: '10.2.0.1',
      payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'Aarav' },
    });
    const g2 = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      remoteAddress: '10.2.0.2',
      payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'Priya' },
    });
    const body1 = g1.json<{ sessionId: string; guestToken: string; participantId: string }>();
    const body2 = g2.json<{ sessionId: string; guestToken: string; participantId: string }>();
    return { venueId: floors.venueId, tableId, g1: body1, g2: body2 };
  }

  it('supports concurrent 2-phone shared cart edits, WS updates, modifier validation, and item removal', async () => {
    const app = getApp();
    const { venueId, tableId, g1, g2 } = await createTempTableAndJoinTwoGuests();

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
            basePriceMinor: number;
            variants: Array<{ id: string; priceDeltaMinor: number | null; isDefault: boolean }>;
            modifierGroupIds: string[];
          }>;
        }>;
      }>;
      modifierGroups: Array<{
        id: string;
        minSelect: number;
        maxSelect: number;
        modifiers: Array<{ id: string; priceDeltaMinor: number }>;
      }>;
    }>();

    const allItems = menu.menus.flatMap((m) => m.categories.flatMap((c) => c.items));
    const paneer = allItems.find((i) => i.sku === 'ST-01');
    const chai = allItems.find((i) => i.sku === 'BV-01');
    expect(paneer).toBeDefined();
    expect(chai).toBeDefined();
    if (paneer === undefined || chai === undefined) {
      throw new Error('Seeded menu items missing');
    }

    const spiceGroup = menu.modifierGroups.find((mg) => mg.minSelect >= 1 || mg.modifiers.length > 0);
    const firstModId = spiceGroup?.modifiers[0]?.id;

    const client = ioClient(baseUrl, {
      auth: { guestToken: g2.guestToken },
      transports: ['websocket'],
    });

    try {
      await new Promise<void>((resolve, reject) => {
        client.on('connect', () => {
          client.emit('room:join', `session:${g1.sessionId}`, (ack: { ok: boolean }) => {
            if (ack.ok) {
              resolve();
            } else {
              reject(new Error('Failed to join guest session room'));
            }
          });
        });
        client.on('connect_error', reject);
      });

      const wsEvents: Array<{ type: string }> = [];
      client.on('event', (ev: { type: string }) => {
        wsEvents.push(ev);
      });

      // Invalid modifier check (unknown UUID) -> 400
      const badModRes = await app.fastify.inject({
        method: 'PUT',
        url: '/v1/guest/cart/items',
        headers: { authorization: `Bearer ${g1.guestToken}` },
        payload: {
          itemId: paneer.id,
          modifierIds: ['019372a1-0000-7000-8000-000000000777'],
          qty: 1,
        },
      });
      expect(badModRes.statusCode).toBe(400);

      // Concurrent 2-phone cart edits
      const halfVariant = paneer.variants.find((v) => (v.priceDeltaMinor ?? 0) < 0);
      const [add1, add2] = await Promise.all([
        app.fastify.inject({
          method: 'PUT',
          url: '/v1/guest/cart/items',
          headers: { authorization: `Bearer ${g1.guestToken}` },
          payload: {
            itemId: paneer.id,
            variantId: halfVariant?.id ?? null,
            modifierIds: firstModId !== undefined ? [firstModId] : [],
            qty: 2,
            notes: 'Extra crisp please',
          },
        }),
        app.fastify.inject({
          method: 'PUT',
          url: '/v1/guest/cart/items',
          headers: { authorization: `Bearer ${g2.guestToken}` },
          payload: {
            itemId: chai.id,
            qty: 1,
          },
        }),
      ]);
      expect(add1.statusCode).toBe(200);
      expect(add2.statusCode).toBe(200);

      // Merge increment when g2 adds same chai again
      const add2Again = await app.fastify.inject({
        method: 'PUT',
        url: '/v1/guest/cart/items',
        headers: { authorization: `Bearer ${g2.guestToken}` },
        payload: { itemId: chai.id, qty: 2 },
      });
      expect(add2Again.statusCode).toBe(200);

      const cartRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/guest/cart',
        headers: { authorization: `Bearer ${g1.guestToken}` },
      });
      expect(cartRes.statusCode).toBe(200);
      const cartBody = cartRes.json<{
        version: number;
        items: Array<{
          id: string;
          addedByName: string;
          itemId: string;
          qty: number;
          unitPriceMinor: number;
        }>;
        pricing: { subtotalMinor: number; taxMinor: number; totalMinor: number };
      }>();
      expect(cartBody.items).toHaveLength(2);
      const chaiLine = cartBody.items.find((i) => i.itemId === chai.id);
      expect(chaiLine?.qty).toBe(3);
      expect(chaiLine?.addedByName).toBe('Priya');
      expect(cartBody.pricing.totalMinor).toBeGreaterThan(cartBody.pricing.subtotalMinor);

      // Delete one line
      const delRes = await app.fastify.inject({
        method: 'DELETE',
        url: `/v1/guest/cart/items/${chaiLine?.id ?? ''}`,
        headers: { authorization: `Bearer ${g1.guestToken}` },
      });
      expect(delRes.statusCode).toBe(200);

      // Pump outbox once & verify guest WS received cart.updated + guest /v1/sync works
      await getApp().outboxPublisher.flushOnce();
      await new Promise((r) => setTimeout(r, 80));
      expect(wsEvents.some((e) => e.type === 'cart.updated')).toBe(true);

      const syncOk = await app.fastify.inject({
        method: 'GET',
        url: `/v1/sync?room=${encodeURIComponent(`session:${g1.sessionId}`)}&sinceSeq=0`,
        headers: { authorization: `Bearer ${g2.guestToken}` },
      });
      expect(syncOk.statusCode).toBe(200);
      expect(syncOk.json<{ events: unknown[] }>().events.length).toBeGreaterThanOrEqual(1);

      const syncForbidden = await app.fastify.inject({
        method: 'GET',
        url: `/v1/sync?room=${encodeURIComponent(`venue:${venueId}:orders`)}&sinceSeq=0`,
        headers: { authorization: `Bearer ${g2.guestToken}` },
      });
      expect(syncForbidden.statusCode).toBe(403);
    } finally {
      client.disconnect();
      await withSystemDb(adminPool, async (clientDb) => {
        await clientDb.query(`DELETE FROM carts WHERE session_id = $1`, [g1.sessionId]);
        await clientDb.query(`DELETE FROM table_sessions WHERE id = $1`, [g1.sessionId]);
        await clientDb.query(`DELETE FROM tables WHERE id = $1`, [tableId]);
      });
    }
  });

  it('enforces age gate, idempotent server-priced submit, finite stock partial accept, cooldown, and cancel-before-confirm', async () => {
    const app = getApp();
    const { venueId, tableId, g1 } = await createTempTableAndJoinTwoGuests();

    const menuRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/public/venues/spiceco/menu',
    });
    const allItems = menuRes
      .json<{
        menus: Array<{
          categories: Array<{ id: string; items: Array<{ id: string; sku: string | null }> }>;
        }>;
      }>()
      .menus.flatMap((m) => m.categories.flatMap((c) => c.items.map((i) => ({ ...i, catId: c.id }))));

    const beer = allItems.find((i) => i.sku === 'BV-08');
    const startersCatId = allItems.find((i) => i.sku === 'ST-01')?.catId ?? '';
    expect(beer).toBeDefined();
    if (beer === undefined) {
      throw new Error('Seeded 21+ item missing');
    }

    // Create a temporary finite-stock item (qty = 1) via Admin Catalog
    const limitedRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/items',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        venueId,
        categoryId: startersCatId,
        basePriceMinor: 25000,
        translations: [{ locale: 'en', name: 'Limited Saffron Tart', description: 'Limited batch' }],
      },
    });
    expect(limitedRes.statusCode).toBe(201);
    const limitedItemId = limitedRes.json<{ id: string }>().id;
    await withSystemDb(adminPool, async (c) => {
      await c.query(`UPDATE menu_items SET stock_mode = 'finite', stock_count = 1 WHERE id = $1`, [
        limitedItemId,
      ]);
    });

    let createdOrderId = '';
    try {
      // Lower cooldown to 2s on venue_settings? Keep seeded 15s and test cooldown 429 directly!
      await app.fastify.inject({
        method: 'PUT',
        url: '/v1/guest/cart/items',
        headers: { authorization: `Bearer ${g1.guestToken}` },
        payload: { itemId: beer.id, qty: 1 },
      });

      const addLimitedTooMany = await app.fastify.inject({
        method: 'PUT',
        url: '/v1/guest/cart/items',
        headers: { authorization: `Bearer ${g1.guestToken}` },
        payload: { itemId: limitedItemId, qty: 1 },
      });
      expect(addLimitedTooMany.statusCode).toBe(200);
      const limitedLineId = addLimitedTooMany.json<{ cartItemId: string }>().cartItemId;

      // Validate flags age confirmation requirement
      const valRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/cart/validate',
        headers: { authorization: `Bearer ${g1.guestToken}` },
      });
      expect(valRes.statusCode).toBe(200);
      expect(valRes.json<{ issues: Array<{ code: string }> }>().issues.some((i) => i.code === 'age_confirmation_required')).toBe(
        true,
      );

      // Submit without ageConfirmed -> 400 AGE_CONFIRMATION_REQUIRED
      const noAgeOrder = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: { authorization: `Bearer ${g1.guestToken}` },
        payload: { ageConfirmed: false },
      });
      expect(noAgeOrder.statusCode).toBe(400);

      // Simulate stock reduced to 0 concurrently while item sits in cart -> 409 partial acceptance UX error
      await withSystemDb(adminPool, async (c) => {
        await c.query(`UPDATE menu_items SET stock_count = 0 WHERE id = $1`, [limitedItemId]);
      });

      const partialRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: { authorization: `Bearer ${g1.guestToken}` },
        payload: { ageConfirmed: true },
      });
      expect(partialRes.statusCode).toBe(409);
      const partialErr = partialRes.json<{
        code: string;
        details: { unavailableCartItemIds: string[]; availableCartItemIds: string[] };
      }>();
      expect(partialErr.code).toBe('CONFLICT_STOCK_UNAVAILABLE');
      expect(partialErr.details.unavailableCartItemIds).toContain(limitedLineId);
      expect(partialErr.details.availableCartItemIds.length).toBeGreaterThanOrEqual(1);

      // Restore stock to 1 and test valid idempotent submission + finite decrement to 0
      await withSystemDb(adminPool, async (c) => {
        await c.query(`UPDATE menu_items SET stock_count = 1 WHERE id = $1`, [limitedItemId]);
      });

      const idemKey = uuidv7();
      const orderRes1 = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: {
          authorization: `Bearer ${g1.guestToken}`,
          'idempotency-key': idemKey,
        },
        payload: { ageConfirmed: true },
      });
      expect(orderRes1.statusCode).toBe(201);
      const order1 = orderRes1.json<OrderSummary>();
      createdOrderId = order1.id;
      expect(order1.number).toMatch(/^#\d{4}$/);
      expect(order1.status).toBe('submitted');
      expect(order1.canCancel).toBe(true);
      expect(order1.items).toHaveLength(2);

      // Verify finite stock atomically hit 0 and flipped is_available = false
      await withSystemDb(adminPool, async (c) => {
        const sRes = await c.query<{ stock_count: number; is_available: boolean }>(
          `SELECT stock_count, is_available FROM menu_items WHERE id = $1`,
          [limitedItemId],
        );
        expect(sRes.rows[0]?.stock_count).toBe(0);
        expect(sRes.rows[0]?.is_available).toBe(false);
      });

      // Same Idempotency-Key replays exact response with Idempotency-Replayed: true
      const orderReplay = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: {
          authorization: `Bearer ${g1.guestToken}`,
          'idempotency-key': idemKey,
        },
        payload: { ageConfirmed: true },
      });
      expect(orderReplay.statusCode).toBe(201);
      expect(orderReplay.headers['idempotency-replayed']).toBe('true');
      expect(orderReplay.json<OrderSummary>().id).toBe(order1.id);

      // Cooldown enforcement on rapid second round -> 429 with Retry-After
      await app.fastify.inject({
        method: 'PUT',
        url: '/v1/guest/cart/items',
        headers: { authorization: `Bearer ${g1.guestToken}` },
        payload: { itemId: beer.id, qty: 1 },
      });
      const cooldownRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: { authorization: `Bearer ${g1.guestToken}` },
        payload: { ageConfirmed: true },
      });
      expect(cooldownRes.statusCode).toBe(429);
      expect(cooldownRes.headers['retry-after']).toBeDefined();

      // Guest can cancel while still in 'submitted' state & restores finite stock
      const cancelRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/orders/${order1.id}/cancel`,
        headers: { authorization: `Bearer ${g1.guestToken}` },
      });
      expect(cancelRes.statusCode).toBe(200);
      expect(cancelRes.json<{ status: string }>().status).toBe('cancelled');

      await withSystemDb(adminPool, async (c) => {
        const sRes = await c.query<{ stock_count: number; is_available: boolean }>(
          `SELECT stock_count, is_available FROM menu_items WHERE id = $1`,
          [limitedItemId],
        );
        expect(sRes.rows[0]?.stock_count).toBe(1);
        expect(sRes.rows[0]?.is_available).toBe(true);
      });

      // Cannot cancel twice or after confirmed -> 409 CONFLICT_STATE_TRANSITION
      const cancelAgain = await app.fastify.inject({
        method: 'POST',
        url: `/v1/guest/orders/${order1.id}/cancel`,
        headers: { authorization: `Bearer ${g1.guestToken}` },
      });
      expect(cancelAgain.statusCode).toBe(409);

      // Hydrate GET /v1/guest/cart with placed/cancelled orders[] + in-place cartItemId update + negative checks
      const hydratedCart = await app.fastify.inject({
        method: 'GET',
        url: '/v1/guest/cart',
        headers: { authorization: `Bearer ${g1.guestToken}` },
      });
      expect(hydratedCart.statusCode).toBe(200);
      const hc = hydratedCart.json<{
        version: number;
        items: Array<{ id: string; itemId: string }>;
        orders: OrderSummary[];
      }>();
      expect(hc.orders.length).toBeGreaterThanOrEqual(1);

      const firstCartItemId = hc.items[0]?.id ?? '';
      const inPlaceUpd = await app.fastify.inject({
        method: 'PUT',
        url: '/v1/guest/cart/items',
        headers: { authorization: `Bearer ${g1.guestToken}` },
        payload: { cartItemId: firstCartItemId, itemId: beer.id, qty: 2 },
      });
      expect(inPlaceUpd.statusCode).toBe(200);

      // Wrong version & missing resource 404 checks
      expect(
        (
          await app.fastify.inject({
            method: 'PUT',
            url: '/v1/guest/cart/items',
            headers: { authorization: `Bearer ${g1.guestToken}` },
            payload: { itemId: beer.id, qty: 1, expectedCartVersion: 9999 },
          })
        ).statusCode,
      ).toBe(409);

      const missingId = '019372a1-0000-7000-8000-000000000999';
      expect(
        (
          await app.fastify.inject({
            method: 'DELETE',
            url: `/v1/guest/cart/items/${missingId}`,
            headers: { authorization: `Bearer ${g1.guestToken}` },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/guest/orders/${missingId}/cancel`,
            headers: { authorization: `Bearer ${g1.guestToken}` },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'DELETE',
            url: `/v1/guest/cart/items/${firstCartItemId}`,
            headers: { authorization: `Bearer ${g1.guestToken}` },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/guest/orders',
            headers: { authorization: `Bearer ${g1.guestToken}` },
            payload: { ageConfirmed: true },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: '/v1/sync?room=invalid-room&sinceSeq=0',
            headers: { authorization: `Bearer ${g1.guestToken}` },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: '/v1/sync?room=session:019372a1-0000-7000-8000-000000000999&sinceSeq=0',
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.fastify.inject({
            method: 'PUT',
            url: '/v1/guest/cart/items',
            headers: { authorization: `Bearer ${g1.guestToken}` },
            payload: { itemId: missingId, qty: 1 },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'PUT',
            url: '/v1/guest/cart/items',
            headers: { authorization: `Bearer ${g1.guestToken}` },
            payload: { itemId: beer.id, variantId: missingId, qty: 1 },
          })
        ).statusCode,
      ).toBe(400);

      // Valid validate + version mismatch on submit + 86'd validate warning
      await app.fastify.inject({
        method: 'PUT',
        url: '/v1/guest/cart/items',
        headers: { authorization: `Bearer ${g1.guestToken}` },
        payload: { itemId: limitedItemId, qty: 1 },
      });
      const validOk = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/cart/validate',
        headers: { authorization: `Bearer ${g1.guestToken}` },
      });
      expect(validOk.statusCode).toBe(200);
      expect(validOk.json<{ valid: boolean }>().valid).toBe(true);

      const staleSubmit = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: { authorization: `Bearer ${g1.guestToken}` },
        payload: { ageConfirmed: true, expectedCartVersion: 9999 },
      });
      expect(staleSubmit.statusCode).toBe(409);

      await withSystemDb(adminPool, async (c) => {
        await c.query(`UPDATE menu_items SET is_available = false WHERE id = $1`, [limitedItemId]);
      });
      const valid86 = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/cart/validate',
        headers: { authorization: `Bearer ${g1.guestToken}` },
      });
      expect(valid86.json<{ valid: boolean; issues: Array<{ code: string }> }>().valid).toBe(false);
      expect(valid86.json<{ issues: Array<{ code: string }> }>().issues[0]?.code).toBe('unavailable');
    } finally {
      await withSystemDb(adminPool, async (c) => {
        if (createdOrderId.length > 0) {
          await c.query(
            `DELETE FROM order_item_modifiers WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = $1)`,
            [createdOrderId],
          );
          await c.query(`DELETE FROM order_items WHERE order_id = $1`, [createdOrderId]);
          await c.query(`DELETE FROM orders WHERE id = $1`, [createdOrderId]);
        }
        await c.query(`DELETE FROM item_translations WHERE item_id = $1`, [limitedItemId]);
        await c.query(`DELETE FROM menu_items WHERE id = $1`, [limitedItemId]);
        await c.query(`DELETE FROM carts WHERE session_id = $1`, [g1.sessionId]);
        await c.query(`DELETE FROM table_sessions WHERE id = $1`, [g1.sessionId]);
        await c.query(`DELETE FROM tables WHERE id = $1`, [tableId]);
      });
    }
  });
});
