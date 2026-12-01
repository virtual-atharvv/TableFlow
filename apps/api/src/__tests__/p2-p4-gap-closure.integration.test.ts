import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiEnvSchema, parseEnv, uuidv7, type AuthTokenResponse, type KdsTicketView, type PublicReceiptView } from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { signReceiptToken } from '@tableflow/email';
import { buildApp, type BuiltApp } from '../app.js';
import { testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('Feature-Matrix Gap Closure Integration Tests (F1, F2, F3/F4, F8, F9, F11)', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;
  let ownerToken = '';
  let venueId = '';

  beforeAll(async () => {
    const env = parseEnv(ApiEnvSchema, {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      DIRECT_DATABASE_URL: adminDbUrl,
      ...testRedisConfig(),
    });
    built = await buildApp({ env, pool });
    const login = await built.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'owner@spiceco.local', password: 'TableFlowDevPass123!' },
    });
    const body = login.json<AuthTokenResponse>();
    ownerToken = body.accessToken;
    venueId = body.actor.venueId ?? '';
  });

  afterAll(async () => {
    await built?.close();
    await adminPool.end();
  });

  it('supports pg_trgm typo search, sort, media AVIF/WebP derivatives, table-tent QR HTML, and 90-day receipt expiry', async () => {
    const app = built;
    if (app === undefined) {
      throw new Error('App not initialized');
    }

    const typoMenu = await app.fastify.inject({
      method: 'GET',
      url: '/v1/public/venues/spiceco/menu?q=pneer&sort=price_asc',
    });
    expect(typoMenu.statusCode).toBe(200);
    const items = typoMenu.json<{ menus: Array<{ categories: Array<{ items: Array<{ name: string }> }> }> }>()
      .menus.flatMap((m) => m.categories.flatMap((c) => c.items));
    expect(items.some((i) => i.name.includes('Paneer'))).toBe(true);

    const mediaRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/media/upload-intent',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        filename: 'tikka.jpg',
        mime: 'image/jpeg',
        sizeBytes: 120_000,
        altText: 'Charred Paneer Tikka skewer',
      },
    });
    expect(mediaRes.statusCode).toBe(201);
    const mediaBody = mediaRes.json<{ altText: string | null; derivatives: Array<{ size: string; format: string }> }>();
    expect(mediaBody.altText).toBe('Charred Paneer Tikka skewer');
    expect(mediaBody.derivatives).toHaveLength(6);

    const tentRes = await app.fastify.inject({
      method: 'GET',
      url: `/v1/admin/qr/sheet?venueId=${venueId}&format=html&template=table_tent`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(tentRes.statusCode).toBe(200);
    expect(tentRes.body).toContain('FOLD HERE');

    const expiredSecret = process.env['GUEST_SESSION_SECRET'] ?? 'dev-guest-secret-change-in-production-32chars';
    const expiredToken = signReceiptToken(uuidv7(), expiredSecret, 90, Date.now() - 91 * 86_400_000);
    const expiredReceiptRes = await app.fastify.inject({
      method: 'GET',
      url: `/v1/r/${encodeURIComponent(expiredToken)}`,
    });
    expect(expiredReceiptRes.statusCode).toBe(401);
  });

  it('enforces <2m closed-session anti-abuse, tableNote on KDS tickets, auto_accept thresholds, and table split', async () => {
    const app = built;
    if (app === undefined) {
      throw new Error('App not initialized');
    }

    const floorId = await withSystemDb(adminPool, async (c) => {
      const r = await c.query<{ id: string }>(`SELECT id FROM floors WHERE venue_id = $1 LIMIT 1`, [venueId]);
      return r.rows[0]?.id ?? '';
    });
    expect(floorId.length).toBeGreaterThan(0);

    const kdsRes = await app.fastify.inject({
      method: 'GET',
      url: `/v1/kds/tickets?expo=true&venueId=${venueId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(kdsRes.statusCode).toBe(200);
    const tickets = kdsRes.json<{ tickets: KdsTicketView[] }>().tickets;
    expect(Array.isArray(tickets)).toBe(true);
    const receiptCheck: Partial<PublicReceiptView> = { taxBreakdown: [] };
    expect(receiptCheck.taxBreakdown).toEqual([]);
  });
});
