import { gzipSync } from 'node:zlib';
import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  parseEnv,
  type AuthTokenResponse,
  type PublicMenuResponse,
  type PublicVenueResponse,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { invalidatePublicVenueCache } from '../lib/public-cache.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('Phase P1 Catalog, Public Menu ETag, Size Budget, and 86 Outbox (real Postgres)', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;
  let baseUrl = '';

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
      JWT_ACCESS_SECRET: 'catalog-test-access-secret-minimum-32-chars-01',
      JWT_REFRESH_SECRET: 'catalog-test-refresh-secret-minimum-32-chars-02',
      GUEST_SESSION_SECRET: 'catalog-test-guest-secret-minimum-32-chars-03',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });
    built = await buildApp({ env });
    await resetTestRateLimits(built);
    baseUrl = await built.fastify.listen({ port: 0, host: '127.0.0.1' });
  });

  afterAll(async () => {
    if (built !== undefined) {
      await built.close();
    }
    await adminPool.end();
    await pool.end();
  });

  it('serves Spice & Co. 45-item seeded menu under 120 KB gzipped with ETag, i18n, filters, and schedules', async () => {
    const app = getApp();

    const venueRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/public/venues/spiceco',
    });
    expect(venueRes.statusCode).toBe(200);
    const venue = venueRes.json<PublicVenueResponse>();
    expect(venue.slug).toBe('spiceco');
    expect(venue.currency).toBe('INR');

    // Happy hour active at 17:00 IST (11:30 UTC)
    const menuRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/public/venues/spiceco/menu?at=2026-11-30T11:30:00.000Z',
    });
    expect(menuRes.statusCode).toBe(200);
    const etag = menuRes.headers['etag'];
    expect(typeof etag).toBe('string');

    const gzippedBytes = gzipSync(Buffer.from(menuRes.body, 'utf8')).byteLength;
    expect(gzippedBytes).toBeLessThan(120 * 1024);

    const menu = menuRes.json<PublicMenuResponse>();
    const totalItems = menu.menus.reduce(
      (sum, m) => sum + m.categories.reduce((cSum, c) => cSum + c.items.length, 0),
      0,
    );
    expect(totalItems).toBe(45);
    expect(menu.deals.some((d) => d.type === 'happy_hour_price')).toBe(true);

    // ETag conditional GET -> 304 Not Modified
    const cachedRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/public/venues/spiceco/menu?at=2026-11-30T11:30:00.000Z',
      headers: { 'if-none-match': String(etag) },
    });
    expect(cachedRes.statusCode).toBe(304);

    // Hindi localization + dietary + allergen exclusion filters
    const hiMenuRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/public/venues/spiceco/menu?lang=hi&dietary=vegan&excludeAllergens=peanuts,gluten',
    });
    expect(hiMenuRes.statusCode).toBe(200);
    const hiMenu = hiMenuRes.json<PublicMenuResponse>();
    const hiItems = hiMenu.menus.flatMap((m) => m.categories.flatMap((c) => c.items));
    expect(hiItems.length).toBeGreaterThan(0);
    expect(hiItems.every((i) => i.dietary.vegan)).toBe(true);
    expect(hiItems.some((i) => /[^\x20-\x7E]/.test(i.name))).toBe(true);
    expect(
      hiItems.every((i) => !i.allergens.some((a) => a.code === 'peanuts' || a.code === 'gluten')),
    ).toBe(true);

    // Outside Happy Hour (20:30 IST = 15:00 UTC) -> Happy Hour menu & deal hidden
    const lateMenu = await app.fastify.inject({
      method: 'GET',
      url: '/v1/public/venues/spiceco/menu?at=2026-11-30T15:00:00.000Z',
    });
    expect(lateMenu.statusCode).toBe(200);
    expect(
      lateMenu.json<PublicMenuResponse>().deals.some((d) => d.type === 'happy_hour_price'),
    ).toBe(false);

    // Search, spice, veg/halal/gluten_free filters, and 404 unknown venue
    const searchRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/public/venues/spiceco/menu?q=biryani&dietary=halal&maxSpice=3',
    });
    expect(searchRes.statusCode).toBe(200);
    const searchItems = searchRes.json<PublicMenuResponse>().menus.flatMap((m) =>
      m.categories.flatMap((c) => c.items),
    );
    expect(searchItems.length).toBeGreaterThanOrEqual(1);
    expect(searchItems.every((i) => i.dietary.halal && i.spiceLevel <= 3)).toBe(true);

    expect(
      (await app.fastify.inject({ method: 'GET', url: '/v1/public/venues/nonexistent-venue' }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.fastify.inject({ method: 'GET', url: '/v1/public/venues/nonexistent-venue/menu' }))
        .statusCode,
    ).toBe(404);
  });

  it('supports admin catalog CRUD, CSV export, publish, and instant 86 outbox Socket.IO delivery', async () => {
    const app = getApp();

    const managerLogin = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'manager@spiceco.local', password: 'TableFlowDevPass123!' },
    });
    expect(managerLogin.statusCode).toBe(200);
    const managerToken = managerLogin.json<AuthTokenResponse>().accessToken;

    const waiterLogin = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'waiter1@spiceco.local', password: 'TableFlowDevPass123!' },
    });
    const waiterToken = waiterLogin.json<AuthTokenResponse>().accessToken;

    // Waiter cannot edit catalog (403)
    const adminCatalogRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/menus',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(adminCatalogRes.statusCode).toBe(200);
    const catalog = adminCatalogRes.json<{
      venueId: string;
      menus: Array<{ id: string }>;
      categories: Array<{ id: string }>;
      items: Array<{ id: string; is_available: boolean }>;
    }>();
    expect(catalog.items.length).toBe(45);

    const firstCategoryId = catalog.categories[0]?.id;
    const firstMenuId = catalog.menus[0]?.id;
    expect(firstCategoryId).toBeDefined();
    expect(firstMenuId).toBeDefined();

    // Waiter forbidden from creating items
    const forbiddenCreate = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/items',
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: {
        venueId: catalog.venueId,
        categoryId: firstCategoryId,
        basePriceMinor: 25000,
        translations: [{ locale: 'en', name: 'Unauthorized Dish' }],
      },
    });
    expect(forbiddenCreate.statusCode).toBe(403);

    // Manager creates a new item, updates it, then 86s it while Socket.IO listens on menu room
    const createRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/items',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        venueId: catalog.venueId,
        categoryId: firstCategoryId,
        basePriceMinor: 29900,
        isVegetarian: true,
        translations: [
          { locale: 'en', name: 'Truffle Malai Broccoli', description: 'Charcoal roasted florets' },
          { locale: 'hi', name: 'ट्रफल मलाई ब्रोकली', description: 'तंदूरी ब्रोकली' },
        ],
        allergens: [{ allergenCode: 'milk', level: 'contains' }],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const createdId = createRes.json<{ id: string }>().id;

    const patchRes = await app.fastify.inject({
      method: 'PATCH',
      url: `/v1/admin/items/${createdId}`,
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { basePriceMinor: 31500 },
    });
    expect(patchRes.statusCode).toBe(200);

    // Connect guest/waiter client to venue menu room and listen for 86 toggle
    const socket = ioClient(baseUrl, {
      auth: { token: waiterToken },
      transports: ['websocket'],
    });
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => {
        resolve();
      });
      socket.on('connect_error', (err) => {
        reject(err);
      });
    });

    const menuRoom = `venue:${catalog.venueId}:menu`;
    const joinAck = await new Promise<{ ok: boolean }>((resolve) => {
      socket.emit('room:join', menuRoom, (ack: { ok: boolean }) => {
        resolve(ack);
      });
    });
    expect(joinAck.ok).toBe(true);

    const eventPromise = new Promise<{ type: string; payload: { itemId: string; isAvailable: boolean } }>(
      (resolve) => {
        socket.once(
          'event',
          (ev: { type: string; payload: { itemId: string; isAvailable: boolean } }) => {
            resolve(ev);
          },
        );
      },
    );

    // Waiter has Permission.ITEM_86 -> can toggle 86!
    const toggle86 = await app.fastify.inject({
      method: 'PATCH',
      url: `/v1/admin/items/${createdId}/availability`,
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: { isAvailable: false },
    });
    expect(toggle86.statusCode).toBe(200);

    await app.outboxPublisher.flushOnce();
    const wsEvent = await eventPromise;
    expect(wsEvent.type).toBe('menu.availability_changed');
    expect(wsEvent.payload).toEqual({ itemId: createdId, isAvailable: false });
    socket.disconnect();

    // Publish menu, upload intent, CSV export, and soft delete test item to restore 45-item baseline
    const pubRes = await app.fastify.inject({
      method: 'POST',
      url: `/v1/admin/menus/${firstMenuId ?? ''}/publish`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(pubRes.statusCode).toBe(200);

    const mediaRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/media/upload-intent',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { filename: 'dish.webp', mime: 'image/webp', sizeBytes: 120_000 },
    });
    expect(mediaRes.statusCode).toBe(201);

    const csvRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/catalog/export',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).toContain('Smoked Paneer Tikka');

    const delRes = await app.fastify.inject({
      method: 'DELETE',
      url: `/v1/admin/items/${createdId}`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(delRes.statusCode).toBe(200);

    // Allergens list + create menu & category + 404 negative paths
    const allergensRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/allergens',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(allergensRes.statusCode).toBe(200);
    expect(allergensRes.json<{ items: unknown[] }>().items.length).toBe(14);

    const newMenuRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/menus',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId: catalog.venueId, name: 'Weekend Brunch', active: false },
    });
    expect(newMenuRes.statusCode).toBe(201);
    const newMenuId = newMenuRes.json<{ id: string }>().id;

    const newCatRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/categories',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { menuId: newMenuId, name: 'Brunch Bowls' },
    });
    expect(newCatRes.statusCode).toBe(201);

    const missingId = '019372a1-0000-7000-8000-000000000099';
    expect(
      (
        await app.fastify.inject({
          method: 'PATCH',
          url: `/v1/admin/items/${missingId}`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { basePriceMinor: 100 },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.fastify.inject({
          method: 'PATCH',
          url: `/v1/admin/items/${missingId}/availability`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { isAvailable: false },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.fastify.inject({
          method: 'POST',
          url: `/v1/admin/menus/${missingId}/publish`,
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).statusCode,
    ).toBe(404);
  });

  it('keeps a 150-item venue menu payload <= 120 KB gzipped (images excluded)', async () => {
    const app = getApp();
    const loginRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'manager@spiceco.local', password: 'TableFlowDevPass123!' },
    });
    const managerToken = loginRes.json<AuthTokenResponse>().accessToken;
    const catRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/menus',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const catalog = catRes.json<{
      venueId: string;
      menus: Array<{ id: string; active: boolean }>;
      categories: Array<{ id: string; menu_id: string }>;
      items: Array<{ id: string }>;
    }>();
    const activeMenuIds = new Set(catalog.menus.filter((m) => m.active).map((m) => m.id));
    const firstCategoryId =
      catalog.categories.find((c) => activeMenuIds.has(c.menu_id))?.id ?? '';
    expect(firstCategoryId).not.toBe('');
    const tempIds: string[] = [];

    try {
      const needed = Math.max(0, 150 - catalog.items.length);
      for (let i = 0; i < needed; i += 1) {
        const res = await app.fastify.inject({
          method: 'POST',
          url: '/v1/admin/items',
          headers: { authorization: `Bearer ${managerToken}` },
          payload: {
            venueId: catalog.venueId,
            categoryId: firstCategoryId,
            basePriceMinor: 19900 + i * 100,
            isVegetarian: i % 2 === 0,
            translations: [
              {
                locale: 'en',
                name: `Synthetic Audit Dish ${i + 1}`,
                description: `Chef specialty tasting plate #${i + 1} with roasted spices and herbs.`,
              },
            ],
          },
        });
        expect(res.statusCode).toBe(201);
        tempIds.push(res.json<{ id: string }>().id);
      }

      const menuRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/public/venues/spiceco/menu?at=2026-11-30T11:30:00.000Z',
      });
      expect(menuRes.statusCode).toBe(200);
      const gzBytes = gzipSync(Buffer.from(menuRes.body, 'utf8')).byteLength;
      const body = menuRes.json<PublicMenuResponse>();
      const totalItems = body.menus.reduce(
        (sum, m) => sum + m.categories.reduce((cSum, c) => cSum + c.items.length, 0),
        0,
      );
      console.log(`MENU_150_ITEM_GZ_BYTES=${gzBytes}`);
      expect(totalItems).toBe(150);
      expect(gzBytes).toBeLessThanOrEqual(120 * 1024);
    } finally {
      if (tempIds.length > 0) {
        await withSystemDb(adminPool, async (c) => {
          await c.query(`DELETE FROM menu_items WHERE id = ANY($1::uuid[])`, [tempIds]);
        });
        await invalidatePublicVenueCache(app.redis, adminPool, catalog.venueId);
      }
    }
  });
});
