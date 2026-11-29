import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type ApiEnv,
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
import { InMemoryEmailProvider } from '@tableflow/email';
import { buildApp, type BuiltApp } from '../app.js';
import { dispatchReceiptDelivery } from '../routes/receipts-reviews.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('Step 3 Additional API Branch Coverage (ordering, billing, receipts, auth, admin)', () => {
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;
  let apiEnv: ApiEnv | undefined;
  let ownerToken = '';
  let managerToken = '';
  let waiterToken = '';
  let tenantId = '';
  let venueId = '';
  let floorId = '';

  const createdMenuIds: string[] = [];
  const createdModGroupIds: string[] = [];
  const createdTableIds: string[] = [];
  const createdSessionIds: string[] = [];
  const createdOrderIds: string[] = [];

  beforeAll(async () => {
    const env = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      ...testRedisConfig(),
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'step3-more-access-secret-min-32-chars-01',
      JWT_REFRESH_SECRET: 'step3-more-refresh-secret-min-32-chars-02',
      GUEST_SESSION_SECRET: 'step3-more-guest-secret-min-32-chars-003',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });
    apiEnv = env;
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
    venueId = floors.venueId;
    floorId = floors.floors[0]?.id ?? '';

    await withSystemDb(adminPool, async (c) => {
      const r = await c.query<{ tenant_id: string }>(`SELECT tenant_id FROM venues WHERE id = $1`, [
        venueId,
      ]);
      tenantId = r.rows[0]?.tenant_id ?? '';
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
        await c
          .query(`DELETE FROM order_items WHERE order_id = ANY($1::uuid[])`, [createdOrderIds])
          .catch(() => {});
        await c.query(`DELETE FROM orders WHERE id = ANY($1::uuid[])`, [createdOrderIds]).catch(() => {});
      }

      if (createdSessionIds.length > 0) {
        await c
          .query(`DELETE FROM reviews WHERE session_id = ANY($1::uuid[])`, [createdSessionIds])
          .catch(() => {});
        await c
          .query(`DELETE FROM feedback_private WHERE session_id = ANY($1::uuid[])`, [createdSessionIds])
          .catch(() => {});
        await c
          .query(`DELETE FROM receipts WHERE session_id = ANY($1::uuid[])`, [createdSessionIds])
          .catch(() => {});
        await c
          .query(`DELETE FROM service_requests WHERE session_id = ANY($1::uuid[])`, [createdSessionIds])
          .catch(() => {});
        await c
          .query(
            `DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE session_id = ANY($1::uuid[]))`,
            [createdSessionIds],
          )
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
          .query(
            `DELETE FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = ANY($1::uuid[]))`,
            [createdSessionIds],
          )
          .catch(() => {});
        await c
          .query(
            `DELETE FROM bill_adjustments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = ANY($1::uuid[]))`,
            [createdSessionIds],
          )
          .catch(() => {});
        await c
          .query(
            `DELETE FROM bill_lines WHERE bill_id IN (SELECT id FROM bills WHERE session_id = ANY($1::uuid[]))`,
            [createdSessionIds],
          )
          .catch(() => {});
        await c.query(`DELETE FROM bills WHERE session_id = ANY($1::uuid[])`, [createdSessionIds]).catch(() => {});
        await c
          .query(`DELETE FROM table_sessions WHERE id = ANY($1::uuid[])`, [createdSessionIds])
          .catch(() => {});
      }

      if (createdTableIds.length > 0) {
        await c.query(`DELETE FROM tables WHERE id = ANY($1::uuid[])`, [createdTableIds]).catch(() => {});
      }

      if (createdModGroupIds.length > 0) {
        await c
          .query(`DELETE FROM item_modifier_groups WHERE group_id = ANY($1::uuid[])`, [createdModGroupIds])
          .catch(() => {});
        await c.query(`DELETE FROM modifiers WHERE group_id = ANY($1::uuid[])`, [createdModGroupIds]).catch(() => {});
        await c
          .query(`DELETE FROM modifier_groups WHERE id = ANY($1::uuid[])`, [createdModGroupIds])
          .catch(() => {});
      }

      if (createdMenuIds.length > 0) {
        await c
          .query(
            `DELETE FROM item_variants WHERE item_id IN (SELECT id FROM menu_items WHERE category_id IN (SELECT id FROM menu_categories WHERE menu_id = ANY($1::uuid[])))`,
            [createdMenuIds],
          )
          .catch(() => {});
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
        await c
          .query(`DELETE FROM menu_categories WHERE menu_id = ANY($1::uuid[])`, [createdMenuIds])
          .catch(() => {});
        await c.query(`DELETE FROM menus WHERE id = ANY($1::uuid[])`, [createdMenuIds]).catch(() => {});
      }
    });
    await built?.close();
    await adminPool.end();
  });

  async function spawnTableAndGuest(name: string): Promise<{
    tableId: string;
    code: string;
    sig: string;
    sessionId: string;
    participantId: string;
    guestToken: string;
  }> {
    if (built === undefined) {
      throw new Error('App not initialized');
    }
    const code = `M${uuidv7().slice(-4).toUpperCase()}`;
    const tRes = await built.fastify.inject({
      method: 'POST',
      url: '/v1/admin/tables',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId, floorId, code, label: `MoreBranch ${code}` },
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
      remoteAddress: `10.45.${Math.floor(Math.random() * 200) + 1}.${Math.floor(Math.random() * 200) + 1}`,
      payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: name },
    });
    const body = scan.json<SessionResolveResponse>();
    createdSessionIds.push(body.sessionId);
    return {
      tableId,
      code,
      sig,
      sessionId: body.sessionId,
      participantId: body.participantId ?? '',
      guestToken: body.guestToken ?? '',
    };
  }

  it('covers guest-ordering finite stock, variant/modifier/maxPerOrder validation, age check, cooldown & staff-order errors', async () => {
    if (built === undefined) {
      throw new Error('App not initialized');
    }

    const menuId = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/menus',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { venueId, name: 'Finite Edge Menu', schedule: { always: true }, active: true, sort: 98 },
      })
    ).json<{ id: string }>().id;
    createdMenuIds.push(menuId);

    const categoryId = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/categories',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { menuId, name: 'Finite Category', sort: 1, visible: true },
      })
    ).json<{ id: string }>().id;

    const itemId = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/admin/items',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          venueId,
          categoryId,
          basePriceMinor: 45000,
          currency: 'INR',
          prepTimeS: 300,
          spiceLevel: 1,
          requiresAgeCheck: true,
          isAvailable: true,
          translations: [{ locale: 'en', name: 'Craft Aged Reserve', description: 'Age gated brew' }],
        },
      })
    ).json<{ id: string }>().id;

    const variantId = uuidv7();
    const modGroupId = uuidv7();
    const modId = uuidv7();
    createdModGroupIds.push(modGroupId);

    await withSystemDb(adminPool, async (c) => {
      await c.query(
        `UPDATE menu_items SET stock_mode = 'finite', stock_count = 3, max_per_order = 2 WHERE id = $1`,
        [itemId],
      );
      await c.query(
        `INSERT INTO item_variants (id, tenant_id, item_id, name, price_delta_minor, sort, is_default)
         VALUES ($1, $2, $3, 'Large Pour', 5000, 1, true)`,
        [variantId, tenantId, itemId],
      );
      await c.query(
        `INSERT INTO modifier_groups (id, tenant_id, venue_id, name, min_select, max_select, required)
         VALUES ($1, $2, $3, 'Ice Option', 1, 1, true)`,
        [modGroupId, tenantId, venueId],
      );
      await c.query(
        `INSERT INTO modifiers (id, tenant_id, group_id, name, price_delta_minor, allergen_overrides, is_default, is_available, sort)
         VALUES ($1, $2, $3, 'Clear Sphere', 0, ARRAY['sulphites']::text[], false, true, 1)`,
        [modId, tenantId, modGroupId],
      );
      await c.query(
        `INSERT INTO item_modifier_groups (id, tenant_id, item_id, group_id, sort) VALUES ($1, $2, $3, $4, 1)`,
        [uuidv7(), tenantId, itemId, modGroupId],
      );
    });

    const g1 = await spawnTableAndGuest('OrderDiner');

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

    // Wrong variantId -> 400
    expect(
      (
        await built.fastify.inject({
          method: 'PUT',
          url: '/v1/guest/cart/items',
          headers: { authorization: `Bearer ${g1.guestToken}` },
          payload: { itemId, variantId: uuidv7(), qty: 1, modifierIds: [modId] },
        })
      ).statusCode,
    ).toBe(400);

    // Qty exceeds maxPerOrder -> 400
    expect(
      (
        await built.fastify.inject({
          method: 'PUT',
          url: '/v1/guest/cart/items',
          headers: { authorization: `Bearer ${g1.guestToken}` },
          payload: { itemId, variantId, qty: 3, modifierIds: [modId] },
        })
      ).statusCode,
    ).toBe(400);

    // Missing required modifier -> 400
    expect(
      (
        await built.fastify.inject({
          method: 'PUT',
          url: '/v1/guest/cart/items',
          headers: { authorization: `Bearer ${g1.guestToken}` },
          payload: { itemId, variantId, qty: 1, modifierIds: [] },
        })
      ).statusCode,
    ).toBe(400);

    // Non-existent cartItemId update / delete -> 404
    expect(
      (
        await built.fastify.inject({
          method: 'PUT',
          url: '/v1/guest/cart/items',
          headers: { authorization: `Bearer ${g1.guestToken}` },
          payload: { cartItemId: uuidv7(), itemId, variantId, qty: 1, modifierIds: [modId] },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'DELETE',
          url: `/v1/guest/cart/items/${uuidv7()}`,
          headers: { authorization: `Bearer ${g1.guestToken}` },
        })
      ).statusCode,
    ).toBe(404);

    // Add valid line qty: 2, then duplicate merge +1 -> exceeds maxPerOrder 400
    const addOk = await built.fastify.inject({
      method: 'PUT',
      url: '/v1/guest/cart/items',
      headers: { authorization: `Bearer ${g1.guestToken}` },
      payload: { itemId, variantId, qty: 2, modifierIds: [modId] },
    });
    expect(addOk.statusCode).toBe(200);
    const { cartItemId, version: vAfterAdd } = addOk.json<{ cartItemId: string; version: number }>();

    expect(
      (
        await built.fastify.inject({
          method: 'PUT',
          url: '/v1/guest/cart/items',
          headers: { authorization: `Bearer ${g1.guestToken}` },
          payload: { itemId, variantId, qty: 1, modifierIds: [modId] },
        })
      ).statusCode,
    ).toBe(400);

    // Validate issues: unavailable (86'd) -> out_of_stock -> insufficient_stock -> max_per_order_exceeded
    await withSystemDb(adminPool, (c) => c.query(`UPDATE menu_items SET is_available = false WHERE id = $1`, [itemId]));
    const valUnavail = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/cart/validate',
        headers: { authorization: `Bearer ${g1.guestToken}` },
      })
    ).json<{ valid: boolean; issues: Array<{ code: string }> }>();
    expect(valUnavail.issues.some((i) => i.code === 'unavailable')).toBe(true);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/orders',
          headers: { authorization: `Bearer ${g1.guestToken}` },
          payload: { ageConfirmed: true },
        })
      ).statusCode,
    ).toBe(409);

    await withSystemDb(adminPool, (c) =>
      c.query(`UPDATE menu_items SET is_available = true, stock_count = 0 WHERE id = $1`, [itemId]),
    );
    const valOos = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/cart/validate',
        headers: { authorization: `Bearer ${g1.guestToken}` },
      })
    ).json<{ issues: Array<{ code: string }> }>();
    expect(valOos.issues.some((i) => i.code === 'out_of_stock')).toBe(true);

    await withSystemDb(adminPool, (c) => c.query(`UPDATE menu_items SET stock_count = 1 WHERE id = $1`, [itemId]));
    const valInsuff = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/cart/validate',
        headers: { authorization: `Bearer ${g1.guestToken}` },
      })
    ).json<{ issues: Array<{ code: string }> }>();
    expect(valInsuff.issues.some((i) => i.code === 'insufficient_stock')).toBe(true);

    await withSystemDb(adminPool, (c) =>
      c.query(`UPDATE menu_items SET stock_count = 10, max_per_order = 1 WHERE id = $1`, [itemId]),
    );
    const valMax = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/cart/validate',
        headers: { authorization: `Bearer ${g1.guestToken}` },
      })
    ).json<{ issues: Array<{ code: string }> }>();
    expect(valMax.issues.some((i) => i.code === 'max_per_order_exceeded')).toBe(true);

    // Restore item & delete line -> re-add 1 unit; test age gate 400 & expectedCartVersion 409
    await withSystemDb(adminPool, (c) =>
      c.query(`UPDATE menu_items SET max_per_order = 5, stock_count = 5 WHERE id = $1`, [itemId]),
    );
    const valAge = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/cart/validate',
        headers: { authorization: `Bearer ${g1.guestToken}` },
      })
    ).json<{ issues: Array<{ code: string }> }>();
    expect(valAge.issues.some((i) => i.code === 'age_confirmation_required')).toBe(true);

    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/orders',
          headers: { authorization: `Bearer ${g1.guestToken}` },
          payload: { expectedCartVersion: vAfterAdd + 99, ageConfirmed: true },
        })
      ).statusCode,
    ).toBe(409);

    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/orders',
          headers: { authorization: `Bearer ${g1.guestToken}` },
          payload: { expectedCartVersion: vAfterAdd, ageConfirmed: false },
        })
      ).statusCode,
    ).toBe(400);

    // Valid order submission (no venue_settings mutation to stay concurrency-safe with guest-ordering.integration.test)
    const ord1 = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/orders',
      headers: { authorization: `Bearer ${g1.guestToken}` },
      payload: { expectedCartVersion: vAfterAdd, ageConfirmed: true },
    });
    expect(ord1.statusCode).toBe(201);
    createdOrderIds.push(ord1.json<OrderSummary>().id);

    // Update existing cart line after re-adding 1 unit
    const addSingle = await built.fastify.inject({
      method: 'PUT',
      url: '/v1/guest/cart/items',
      headers: { authorization: `Bearer ${g1.guestToken}` },
      payload: { itemId, variantId, qty: 1, modifierIds: [modId] },
    });
    expect(addSingle.statusCode).toBe(200);
    const singleLineId = addSingle.json<{ cartItemId: string }>().cartItemId;
    const updLine = await built.fastify.inject({
      method: 'PUT',
      url: '/v1/guest/cart/items',
      headers: { authorization: `Bearer ${g1.guestToken}` },
      payload: { cartItemId: singleLineId, itemId, variantId, qty: 2, modifierIds: [modId], notes: 'Light ice' },
    });
    expect(updLine.statusCode).toBe(200);
    await built.fastify.inject({
      method: 'DELETE',
      url: `/v1/guest/cart/items/${singleLineId}`,
      headers: { authorization: `Bearer ${g1.guestToken}` },
    });

    // Staff-order validation: invalid modifier 400 & insufficient finite stock 409 & ETag 304 on public catalog
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/orders',
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: {
            tableId: g1.tableId,
            items: [{ itemId, variantId, qty: 1, modifierIds: [] }],
          },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/orders',
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: {
            tableId: g1.tableId,
            items: [{ itemId, variantId, qty: 9, modifierIds: [modId] }],
          },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/sessions/${uuidv7()}/transfer`,
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: { toTableId: g1.tableId },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/sessions/${g1.sessionId}/transfer`,
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: { toTableId: g1.tableId },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/sessions/${g1.sessionId}/merge`,
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: { targetSessionId: g1.sessionId },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/sessions/${uuidv7()}/merge`,
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: { targetSessionId: uuidv7() },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await built.fastify.inject({
          method: 'PATCH',
          url: `/v1/tables/${uuidv7()}/status`,
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: { status: 'free' },
        })
      ).statusCode,
    ).toBe(404);

    const cat1 = await built.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' });
    const etag = cat1.headers['etag'];
    if (typeof etag === 'string') {
      const cat304 = await built.fastify.inject({
        method: 'GET',
        url: '/v1/public/venues/spiceco/menu',
        headers: { 'if-none-match': etag },
      });
      expect(cat304.statusCode).toBe(304);
    }

    // Also test closing session then attempting cart update -> 409
    await withSystemDb(adminPool, (c) =>
      c.query(`UPDATE table_sessions SET status = 'closed' WHERE id = $1`, [g1.sessionId]),
    );
    expect(
      (
        await built.fastify.inject({
          method: 'PUT',
          url: '/v1/guest/cart/items',
          headers: { authorization: `Bearer ${g1.guestToken}` },
          payload: { itemId, variantId, qty: 1, modifierIds: [modId] },
        })
      ).statusCode,
    ).toBe(409);
    // Avoid unused warning for cartItemId
    expect(cartItemId.length).toBeGreaterThan(10);
  });

  it('covers billing guards, receipts/reviews/webhooks/PDF, auth failures, and service-request/floor 404s', async () => {
    if (built === undefined) {
      throw new Error('App not initialized');
    }

    const menuRes = await built.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' });
    const plain = menuRes
      .json<PublicMenuResponse>()
      .menus.flatMap((m) => m.categories.flatMap((c) => c.items))
      .find((i) => !i.requiresAgeCheck && i.modifierGroupIds.length === 0 && i.isAvailable);
    if (plain === undefined) {
      throw new Error('Expected plain seed item');
    }

    const host = await spawnTableAndGuest('BillHost');
    const guestBRes = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      remoteAddress: '10.45.99.2',
      payload: { venueSlug: 'spiceco', tableCode: host.code, k: host.sig, displayName: 'BillGuestB' },
    });
    const guestBToken = guestBRes.json<SessionResolveResponse>().guestToken ?? '';

    await built.fastify.inject({
      method: 'PUT',
      url: '/v1/guest/cart/items',
      headers: { authorization: `Bearer ${host.guestToken}` },
      payload: { itemId: plain.id, qty: 2 },
    });
    const ord = (
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: { authorization: `Bearer ${host.guestToken}` },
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

    const bill = (
      await built.fastify.inject({
        method: 'GET',
        url: '/v1/guest/bill',
        headers: { authorization: `Bearer ${host.guestToken}` },
      })
    ).json<BillView>();
    const lineId = bill.lines[0]?.id ?? uuidv7();

    // Missing payment / missing bill / wrong lineId -> 404
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: `/v1/guest/payments/${uuidv7()}`,
          headers: { authorization: `Bearer ${host.guestToken}` },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/bill/payments/intent',
          headers: { authorization: `Bearer ${host.guestToken}` },
          payload: { method: 'card', mode: 'by_item', lineIds: [uuidv7()] },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/bill/payments/intent',
          headers: { authorization: `Bearer ${host.guestToken}` },
          payload: { method: 'card', mode: 'pay_for_others', targetParticipantIds: [uuidv7()] },
        })
      ).statusCode,
    ).toBe(400);

    // Missing bill line claim -> 404; Host claims lineId -> release attempt by GuestB (409) -> expire claim timestamp -> Guest B can claim; fresh active claim blocks Host intent (409)
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/bill/claim',
          headers: { authorization: `Bearer ${host.guestToken}` },
          payload: { billLineId: uuidv7(), action: 'claim' },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/bill/claim',
          headers: { authorization: `Bearer ${host.guestToken}` },
          payload: { billLineId: lineId, action: 'claim' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/bill/claim',
          headers: { authorization: `Bearer ${guestBToken}` },
          payload: { billLineId: lineId, action: 'release' },
        })
      ).statusCode,
    ).toBe(409);
    await withSystemDb(adminPool, (c) =>
      c.query(`UPDATE bill_lines SET claim_expires_at = NOW() - interval '10 minutes' WHERE id = $1`, [lineId]),
    );
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/bill/claim',
          headers: { authorization: `Bearer ${guestBToken}` },
          payload: { billLineId: lineId, action: 'claim' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/bill/payments/intent',
          headers: { authorization: `Bearer ${host.guestToken}` },
          payload: { method: 'card', mode: 'by_item', lineIds: [lineId] },
        })
      ).statusCode,
    ).toBe(409);

    // Cashier missing resources 404
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: `/v1/bills/${uuidv7()}`,
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/payments/${uuidv7()}/capture-cash`,
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/bills/${uuidv7()}/adjust`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { kind: 'discount', amountMinor: 500, reason: 'Missing' },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/bills/${uuidv7()}/void`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { reason: 'Missing' },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/payments/${uuidv7()}/refund`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { amountMinor: 100, reason: 'Missing' },
        })
      ).statusCode,
    ).toBe(404);

    // Create pending intent (guestB locked line), test refund while pending (409), capture via mock webhook, test over-refund 400 & void-when-paid 409
    const payRes = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/bill/payments/intent',
      headers: { authorization: `Bearer ${guestBToken}` },
      payload: { method: 'card', mode: 'by_item', lineIds: [lineId], tipMinor: 100 },
    });
    expect(payRes.statusCode).toBe(201);
    const { payment } = payRes.json<{
      payment: { id: string; providerRef: string | null; amountMinor: number; tipMinor: number };
    }>();

    // Locked line blocks another by_item or pay_for_others attempt (409)
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/bill/payments/intent',
          headers: { authorization: `Bearer ${guestBToken}` },
          payload: { method: 'card', mode: 'by_item', lineIds: [lineId] },
        })
      ).statusCode,
    ).toBe(409);

    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/payments/${payment.id}/refund`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { amountMinor: 100, reason: 'Not captured yet' },
        })
      ).statusCode,
    ).toBe(409);

    // Capture via mock webhook
    await built.fastify.inject({
      method: 'POST',
      url: '/v1/webhooks/mock',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        eventId: `evt_${uuidv7()}`,
        type: 'payment.captured',
        providerRef: payment.providerRef,
        status: 'captured',
      }),
    });

    // Refund exceeding remaining -> 400; void bill with captured payment -> 409
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/payments/${payment.id}/refund`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { amountMinor: payment.amountMinor + payment.tipMinor + 500, reason: 'Too much' },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/bills/${bill.id}/void`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { reason: 'Cannot void paid bill' },
        })
      ).statusCode,
    ).toBe(409);

    // Receipts, reviews, private feedback, resend guards & email webhooks
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/receipts/${uuidv7()}/resend`,
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).statusCode,
    ).toBe(404);

    // Before receipt email or review
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/guest/reviews/google-click',
          headers: { authorization: `Bearer ${host.guestToken}` },
        })
      ).json<{ tracked: boolean }>().tracked,
    ).toBe(false);

    const recNoEmail = (
      await built.fastify.inject({
        method: 'GET',
        url: '/v1/guest/receipt',
        headers: { authorization: `Bearer ${host.guestToken}` },
      })
    ).json<{ receiptId: string; receiptToken: string }>();

    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/receipts/${recNoEmail.receiptId}/resend`,
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).statusCode,
    ).toBe(400);

    // Attach email TWICE -> creates then updates guest_profiles; link creates profile before loyalty_account exists
    const emailAddr = `rec-${uuidv7().slice(-6)}@example.com`;
    await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/receipt-email',
      headers: { authorization: `Bearer ${host.guestToken}` },
      payload: { email: emailAddr, marketingConsent: true, locale: 'en' },
    });
    await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/receipt-email',
      headers: { authorization: `Bearer ${host.guestToken}` },
      payload: { email: emailAddr, marketingConsent: false, locale: 'hi' },
    });

    // Review rating 5 creates loyalty account & grants 50 pts; then low rating 2 triggers manager alert; private feedback creates manager alert
    const rev5 = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/reviews',
      headers: { authorization: `Bearer ${host.guestToken}` },
      payload: { rating: 5, comment: 'Wonderful chai' },
    });
    expect(rev5.statusCode).toBe(200);
    expect(rev5.json<{ pointsAwarded: number }>().pointsAwarded).toBe(50);

    await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/reviews',
      headers: { authorization: `Bearer ${host.guestToken}` },
      payload: { rating: 2 },
    });
    await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/reviews/google-click',
      headers: { authorization: `Bearer ${host.guestToken}` },
    });
    await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/feedback',
      headers: { authorization: `Bearer ${host.guestToken}` },
      payload: { category: 'speed', message: 'Water took a while', contactOk: true },
    });
    const listRev = await built.fastify.inject({
      method: 'GET',
      url: '/v1/reviews',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(listRev.statusCode).toBe(200);

    // Public receipt token valid JSON & PDF vs invalid token 404
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/v1/r/invalid-receipt-token-1234567890',
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: `/v1/r/${encodeURIComponent(recNoEmail.receiptToken)}?format=pdf`,
        })
      ).headers['content-type'],
    ).toContain('application/pdf');

    // dispatchReceiptDelivery failure -> retry/failed status & email webhooks (bounced, complained, delivered, dup)
    if (apiEnv === undefined) {
      throw new Error('apiEnv not initialized');
    }
    const emailProv = new InMemoryEmailProvider();
    emailProv.failNextSend();
    await withSystemDb(adminPool, (c) =>
      c.query(`UPDATE receipts SET attempts = 7 WHERE id = $1`, [recNoEmail.receiptId]),
    );
    const failedDelivery = await dispatchReceiptDelivery(
      adminPool,
      { env: apiEnv, emailProvider: emailProv },
      recNoEmail.receiptId,
    );
    expect(failedDelivery.status).toBe('failed');

    const resendRes = await built.fastify.inject({
      method: 'POST',
      url: `/v1/cashier/receipts/${recNoEmail.receiptId}/resend`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(resendRes.statusCode).toBe(200);
    const sentDelivery = await dispatchReceiptDelivery(
      adminPool,
      { env: apiEnv, emailProvider: emailProv },
      recNoEmail.receiptId,
    );
    if (sentDelivery.status !== 'sent') {
      const errRow = await withSystemDb(adminPool, (c) =>
        c.query<{ status: string; attempts: number; last_error: string | null }>(
          `SELECT status, attempts, last_error FROM receipts WHERE id = $1`,
          [recNoEmail.receiptId],
        ),
      );
      throw new Error(`Unexpected delivery state: ${JSON.stringify(errRow.rows[0])}`);
    }
    expect(sentDelivery.status).toBe('sent');
    const msgId = sentDelivery.providerMessageId ?? 'mem_fallback';

    for (const evt of ['bounced', 'complained', 'delivered'] as const) {
      const eventId = `em_evt_${evt}_${uuidv7()}`;
      await built.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/email',
        payload: { eventId, event: evt, providerMessageId: msgId, reason: 'test' },
      });
      const dup = await built.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/email',
        payload: { eventId, event: evt, providerMessageId: msgId },
      });
      expect(dup.json<{ duplicate: boolean }>().duplicate).toBe(true);
    }

    // Auth header tampering & service requests / floor / catalog 404 guards
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/v1/orders',
          headers: { authorization: 'Bearer invalid.jwt.token' },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/v1/guest/session',
          headers: { authorization: 'Bearer invalid.jwt.token' },
        })
      ).statusCode,
    ).toBe(401);
    for (const act of ['ack', 'resolve'] as const) {
      expect(
        (
          await built.fastify.inject({
            method: 'POST',
            url: `/v1/service-requests/${uuidv7()}/${act}`,
            headers: { authorization: `Bearer ${waiterToken}` },
          })
        ).statusCode,
      ).toBe(404);
    }
    expect(
      (
        await built.fastify.inject({
          method: 'PATCH',
          url: `/v1/admin/tables/${uuidv7()}`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { label: 'Ghost' },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: `/v1/admin/tables/${uuidv7()}/qr/rotate`,
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'PATCH',
          url: `/v1/admin/items/${uuidv7()}`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { isAvailable: false },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'DELETE',
          url: `/v1/admin/items/${uuidv7()}`,
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await built.fastify.inject({
          method: 'PATCH',
          url: `/v1/admin/items/${uuidv7()}/availability`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { isAvailable: false },
        })
      ).statusCode,
    ).toBe(404);

    // KDS lifecycle missing item guards -> 404 & Table status patch on existing table -> 200
    for (const act of ['start-preparing', 'bump', 'recall', 'serve'] as const) {
      expect(
        (
          await built.fastify.inject({
            method: 'POST',
            url: `/v1/kds/items/${uuidv7()}/${act}`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: {},
          })
        ).statusCode,
      ).toBe(404);
    }
    expect(
      (
        await built.fastify.inject({
          method: 'PATCH',
          url: `/v1/tables/${host.tableId}/status`,
          headers: { authorization: `Bearer ${waiterToken}` },
          payload: { status: 'dirty' },
        })
      ).statusCode,
    ).toBe(200);

    // Auth invalid login + audit query filters + game win/leaderboard/loyalty award flow
    expect(
      (
        await built.fastify.inject({
          method: 'POST',
          url: '/v1/auth/login',
          payload: { email: 'owner@spiceco.local', password: 'WrongPassword!' },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await built.fastify.inject({
          method: 'GET',
          url: '/v1/admin/audit?action=order.confirm&entity=order',
          headers: { authorization: `Bearer ${ownerToken}` },
        })
      ).statusCode,
    ).toBe(200);

    const tttTable = await built.fastify.inject({
      method: 'POST',
      url: '/v1/guest/games/rooms',
      headers: { authorization: `Bearer ${host.guestToken}` },
      payload: { gameType: 'tictactoe', mode: 'table' },
    });
    expect(tttTable.statusCode).toBe(201);
    const tttId = tttTable.json<{ id: string }>().id;
    try {
      expect(
        (
          await built.fastify.inject({
            method: 'POST',
            url: `/v1/guest/games/${tttId}/join`,
            headers: { authorization: `Bearer ${guestBToken}` },
          })
        ).statusCode,
      ).toBe(200);
      await resetTestRateLimits(built);
      // Moves: X=0, O=3, X=1, O=4, X=2 -> X wins!
      for (const [tok, cell] of [
        [host.guestToken, 0],
        [guestBToken, 3],
        [host.guestToken, 1],
        [guestBToken, 4],
        [host.guestToken, 2],
      ] as const) {
        const mv = await built.fastify.inject({
          method: 'POST',
          url: `/v1/guest/games/${tttId}/move`,
          headers: { authorization: `Bearer ${tok}` },
          payload: { move: { cell } },
        });
        expect(mv.statusCode).toBe(200);
      }
      // Finished game blocks further moves -> 409
      expect(
        (
          await built.fastify.inject({
            method: 'POST',
            url: `/v1/guest/games/${tttId}/move`,
            headers: { authorization: `Bearer ${guestBToken}` },
            payload: { move: { cell: 5 } },
          })
        ).statusCode,
      ).toBe(409);
      // Trivia leaderboard GET
      expect(
        (
          await built.fastify.inject({
            method: 'GET',
            url: '/v1/guest/games/leaderboard?gameType=tictactoe',
            headers: { authorization: `Bearer ${host.guestToken}` },
          })
        ).statusCode,
      ).toBe(200);
    } finally {
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM leaderboards WHERE venue_id = $1 AND game_type = 'tictactoe'`, [venueId]).catch(() => {});
        await c.query(`DELETE FROM game_players WHERE room_id = $1`, [tttId]).catch(() => {});
        await c.query(`DELETE FROM game_rooms WHERE id = $1`, [tttId]).catch(() => {});
      });
    }
  });
});
