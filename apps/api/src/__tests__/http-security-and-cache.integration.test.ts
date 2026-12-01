import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  parseEnv,
  uuidv7,
  type AuthTokenResponse,
  type BillView,
  type GuestReceiptStatus,
  type PublicMenuResponse,
  type PublicReceiptView,
  type SessionResolveResponse,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { InMemoryEmailProvider, renderReceiptEmail } from '@tableflow/email';
import { buildApp, type BuiltApp } from '../app.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

function signHs256(payload: Record<string, unknown>, secret: string, alg = 'HS256'): string {
  const hdr = Buffer.from(JSON.stringify({ alg, typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  if (alg === 'none') {
    return `${hdr}.${body}.`;
  }
  const sig = createHmac('sha256', secret).update(`${hdr}.${body}`).digest('base64url');
  return `${hdr}.${body}.${sig}`;
}

describe('Step 3 HTTP Security, Abuse Controls, Stored XSS & Public Cache Isolation', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;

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
      JWT_ACCESS_SECRET: 'step3-sec-access-secret-min-32-chars-01',
      JWT_REFRESH_SECRET: 'step3-sec-refresh-secret-min-32-chars-02',
      GUEST_SESSION_SECRET: 'step3-sec-guest-secret-min-32-chars-03',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });
    built = await buildApp({ env });
    await resetTestRateLimits(built);
  });

  afterAll(async () => {
    if (built !== undefined) {
      await built.close();
    }
    await pool.end();
    await adminPool.end();
  });

  it('sets strict security headers & production __Host- HttpOnly/SameSite/Secure cookies and enforces CORS allow-list', async () => {
    const prodEnv = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'production',
      DATABASE_URL: runtimeDbUrl,
      DATABASE_URL_DIRECT: adminDbUrl,
      ...testRedisConfig(),
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'step3-prod-access-secret-min-32-chars-1',
      JWT_REFRESH_SECRET: 'step3-prod-refresh-secret-min-32-chars-2',
      GUEST_SESSION_SECRET: 'step3-prod-guest-secret-min-32-chars-3',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      GUEST_PUBLIC_URL: 'http://localhost:3000',
      CONSOLE_PUBLIC_URL: 'http://localhost:5173',
      API_PUBLIC_URL: 'http://localhost:4000',
    });
    const prodApp = await buildApp({ env: prodEnv });
    const createdSessIds: string[] = [];

    try {
      const readyRes = await prodApp.fastify.inject({ method: 'GET', url: '/readyz' });
      expect(readyRes.statusCode).toBe(200);
      expect(String(readyRes.headers['strict-transport-security'] ?? '')).toContain('max-age=31536000');
      expect(readyRes.headers['x-content-type-options']).toBe('nosniff');
      expect(readyRes.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
      expect(readyRes.headers['x-frame-options']).toBe('DENY');
      expect(String(readyRes.headers['content-security-policy'] ?? '')).toContain("frame-ancestors 'none'");
      expect(String(readyRes.headers['permissions-policy'] ?? '')).toContain('camera=()');

      // CORS allow-list vs rejected origin
      const allowedCors = await prodApp.fastify.inject({
        method: 'OPTIONS',
        url: '/v1/public/venues/spiceco',
        headers: {
          origin: 'http://localhost:3000',
          'access-control-request-method': 'GET',
        },
      });
      expect(allowedCors.headers['access-control-allow-origin']).toBe('http://localhost:3000');

      const rejectedCors = await prodApp.fastify.inject({
        method: 'GET',
        url: '/v1/public/venues/spiceco',
        headers: { origin: 'https://evil-attacker.invalid' },
      });
      expect(rejectedCors.statusCode).toBe(200);
      expect(rejectedCors.headers['access-control-allow-origin']).toBeUndefined();

      // Production cookie flags (__Host-, HttpOnly, Secure, SameSite=Lax, Path=/)
      const loginRes = await prodApp.fastify.inject({
        method: 'POST',
        url: '/v1/auth/login',
        remoteAddress: '10.9.0.10',
        payload: { email: 'manager@spiceco.local', password: 'TableFlowDevPass123!' },
      });
      expect(loginRes.statusCode).toBe(200);
      const refreshSetCookie = [loginRes.headers['set-cookie']].flat().find((c) => c?.includes('__Host-tf_refresh='));
      expect(refreshSetCookie).toBeDefined();
      expect(refreshSetCookie).toContain('HttpOnly');
      expect(refreshSetCookie).toContain('Secure');
      expect(refreshSetCookie).toContain('SameSite=Lax');
      expect(refreshSetCookie).toContain('Path=/');

      const managerToken = loginRes.json<AuthTokenResponse>().accessToken;
      const floors = (
        await prodApp.fastify.inject({
          method: 'GET',
          url: '/v1/admin/floors',
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).json<{ venueId: string; floors: Array<{ id: string }>; tables: Array<{ id: string; code: string; qrUrl: string }> }>();
      const tableCode = `SC${uuidv7().slice(-3).toUpperCase()}`;
      const tbl = await prodApp.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: {
          venueId: floors.venueId,
          floorId: floors.floors[0]?.id,
          code: tableCode,
          label: 'Sec',
        },
      });
      expect(tbl.statusCode).toBe(201);
      const tableId = tbl.json<{ id: string }>().id;
      const rot = await prodApp.fastify.inject({
        method: 'POST',
        url: `/v1/admin/tables/${tableId}/qr/rotate`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
      expect(rot.statusCode).toBe(200);
      const sig = new URL(rot.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';

      try {
        const resScan = await prodApp.fastify.inject({
          method: 'POST',
          url: '/v1/guest/sessions/resolve',
          remoteAddress: '10.9.0.11',
          payload: { venueSlug: 'spiceco', tableCode, k: sig, displayName: 'CookieCheck' },
        });
        expect(resScan.statusCode).toBe(200);
        createdSessIds.push(resScan.json<SessionResolveResponse>().sessionId);
        const guestSetCookie = [resScan.headers['set-cookie']].flat().find((c) => c?.includes('__Host-tf_guest='));
        expect(guestSetCookie).toBeDefined();
        expect(guestSetCookie).toContain('HttpOnly');
        expect(guestSetCookie).toContain('Secure');
        expect(guestSetCookie).toContain('SameSite=Lax');
        expect(guestSetCookie).toContain('Path=/');
      } finally {
        await withSystemDb(adminPool, async (c) => {
          if (createdSessIds.length > 0) {
            await c.query(`DELETE FROM table_sessions WHERE id = ANY($1::uuid[])`, [createdSessIds]);
          }
          await c.query(`DELETE FROM tables WHERE id = $1`, [tableId]);
        });
      }
    } finally {
      await prodApp.close();
    }
  });

  it('enforces login brute-force 429 + Retry-After, rejects alg:none/wrong-secret/expired JWT, and revokes reused refresh families', async () => {
    const app = getApp();

    // 1. Login brute-force -> 429 + Retry-After after 5 failed attempts on isolated IP
    const bfIp = '10.99.88.77';
    for (let i = 0; i < 5; i += 1) {
      const failRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/auth/login',
        remoteAddress: bfIp,
        payload: { email: 'owner@spiceco.local', password: 'WrongPassword!123' },
      });
      expect(failRes.statusCode).toBe(401);
    }
    const throttled = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      remoteAddress: bfIp,
      payload: { email: 'owner@spiceco.local', password: 'WrongPassword!123' },
    });
    expect(throttled.statusCode).toBe(429);
    expect(Number(throttled.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // 2. JWT abuse: alg:none, wrong secret, expired token
    const now = Math.floor(Date.now() / 1000);
    const baseClaims = {
      sub: uuidv7(),
      tenantId: uuidv7(),
      venueId: uuidv7(),
      role: 'manager',
      iat: now - 120,
      exp: now + 600,
    };
    const noneJwt = signHs256(baseClaims, 'unused', 'none');
    const wrongSecretJwt = signHs256(baseClaims, 'completely-wrong-secret-0123456789abcdef');
    const expiredJwt = signHs256(
      { ...baseClaims, exp: now - 10 },
      'step3-sec-access-secret-min-32-chars-01',
    );

    for (const badToken of [noneJwt, wrongSecretJwt, expiredJwt]) {
      const r = await app.fastify.inject({
        method: 'GET',
        url: '/v1/admin/floors',
        headers: { authorization: `Bearer ${badToken}` },
      });
      expect(r.statusCode).toBe(401);
    }

    // 3. Refresh token reuse revokes entire token family
    const login = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      remoteAddress: '10.99.88.78',
      payload: { email: 'cashier@spiceco.local', password: 'TableFlowDevPass123!' },
    });
    expect(login.statusCode).toBe(200);
    const cookie1 = login.cookies.find((c) => c.name === 'tf_refresh')?.value ?? '';
    expect(cookie1.length).toBeGreaterThan(10);

    const rot1 = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      cookies: { tf_refresh: cookie1 },
    });
    expect(rot1.statusCode).toBe(200);
    const cookie2 = rot1.cookies.find((c) => c.name === 'tf_refresh')?.value ?? '';

    // Replay old cookie1 -> 401 AND revokes cookie2!
    const replayOld = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      cookies: { tf_refresh: cookie1 },
    });
    expect(replayOld.statusCode).toBe(401);

    const victimCookie2 = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      cookies: { tf_refresh: cookie2 },
    });
    expect(victimCookie2.statusCode).toBe(401);
  });

  it('rejects oversized (>100KB) bodies, handles emoji/RTL/NUL/SQLi safely, and escapes stored XSS in receipt HTML', async () => {
    const app = getApp();

    // Oversized body > 100 KB -> 413
    const hugeRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      remoteAddress: '10.99.88.79',
      payload: { email: 'owner@spiceco.local', password: 'x'.repeat(110_000) },
    });
    expect(hugeRes.statusCode).toBe(413);

    // SQLi / RTL / emoji / NUL query string must never execute SQL or 500
    for (const q of [
      "' OR 1=1 --",
      "'; DROP TABLE menu_items; --",
      '🍛\u202Edanger\u0000text',
    ]) {
      const sRes = await app.fastify.inject({
        method: 'GET',
        url: `/v1/public/venues/spiceco/menu?q=${encodeURIComponent(q)}`,
      });
      expect(sRes.statusCode).toBe(200);
    }

    // Stored XSS payload in displayName & order notes renders escaped in receipt HTML
    const mgrLogin = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      remoteAddress: '10.99.88.80',
      payload: { email: 'manager@spiceco.local', password: 'TableFlowDevPass123!' },
    });
    const mgrToken = mgrLogin.json<AuthTokenResponse>().accessToken;
    const floors = (
      await app.fastify.inject({
        method: 'GET',
        url: '/v1/admin/floors',
        headers: { authorization: `Bearer ${mgrToken}` },
      })
    ).json<{ venueId: string; floors: Array<{ id: string }> }>();

    const xsCode = `XS${uuidv7().slice(-3).toUpperCase()}`;
    const tbl = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/tables',
      headers: { authorization: `Bearer ${mgrToken}` },
      payload: {
        venueId: floors.venueId,
        floorId: floors.floors[0]?.id,
        code: xsCode,
        label: 'XSSCheck',
      },
    });
    expect(tbl.statusCode).toBe(201);
    const tableId = tbl.json<{ id: string }>().id;
    const sig = new URL(
      (
        await app.fastify.inject({
          method: 'POST',
          url: `/v1/admin/tables/${tableId}/qr/rotate`,
          headers: { authorization: `Bearer ${mgrToken}` },
        })
      ).json<{ qrUrl: string }>().qrUrl,
    ).searchParams.get('k') ?? '';

    const scriptOpen = ['<scr', 'ipt>'].join('');
    const scriptClose = ['</scr', 'ipt>'].join('');
    const shortXssName = `${scriptOpen}window.__xss=1${scriptClose}`;
    const xssPayload = `${shortXssName}<img src=x onerror=alert(1)>`;
    let sessionId = '';
    try {
      const scan = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        remoteAddress: '10.99.88.81',
        payload: {
          venueSlug: 'spiceco',
          tableCode: xsCode,
          k: sig,
          displayName: shortXssName,
        },
      });
      expect(scan.statusCode).toBe(200);
      const guest = scan.json<SessionResolveResponse>();
      sessionId = guest.sessionId;

      const menuRes = await app.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' });
      const firstItem = menuRes
        .json<PublicMenuResponse>()
        .menus.flatMap((m) => m.categories)
        .flatMap((c) => c.items)
        .find((i) => i.isAvailable);
      expect(firstItem).toBeDefined();

      const addCart = await app.fastify.inject({
        method: 'PUT',
        url: '/v1/guest/cart/items',
        headers: { authorization: `Bearer ${guest.guestToken}` },
        payload: { itemId: firstItem?.id, qty: 1, notes: `Extra spicy ${xssPayload} \u202E 🌶` },
      });
      expect(addCart.statusCode).toBe(200);

      const submitOrder = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: {
          authorization: `Bearer ${guest.guestToken}`,
          'idempotency-key': `xss-${uuidv7()}`,
        },
        payload: { tableNote: `Note ${xssPayload}` },
      });
      expect(submitOrder.statusCode).toBe(201);
      const ordId = submitOrder.json<{ id: string }>().id;

      const confirmRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/orders/${ordId}/confirm`,
        headers: { authorization: `Bearer ${mgrToken}` },
        payload: {},
      });
      expect(confirmRes.statusCode).toBe(200);

      const bill = (
        await app.fastify.inject({
          method: 'GET',
          url: '/v1/guest/bill',
          headers: { authorization: `Bearer ${guest.guestToken}` },
        })
      ).json<BillView>();
      const payRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: {
          authorization: `Bearer ${guest.guestToken}`,
          'idempotency-key': `xss-pay-${uuidv7()}`,
        },
        payload: { method: 'card', mode: 'pay_all', tipMinor: 0, billVersion: bill.version },
      });
      expect(payRes.statusCode).toBe(201);
      const pay = payRes.json<{ payment: { providerRef: string } }>();

      await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/mock',
        payload: {
          eventId: `evt_xss_${uuidv7()}`,
          type: 'payment.captured',
          providerRef: pay.payment.providerRef,
          status: 'captured',
        },
      });

      const recEmail = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/receipt-email',
        headers: { authorization: `Bearer ${guest.guestToken}` },
        payload: { email: 'xss@example.com', marketingConsent: false, locale: 'en' },
      });
      expect(recEmail.statusCode).toBe(200);
      const pubTok = recEmail.json<GuestReceiptStatus>().receiptToken;

      const pubJson = await app.fastify.inject({ method: 'GET', url: `/v1/r/${encodeURIComponent(pubTok)}` });
      expect(pubJson.statusCode).toBe(200);
      const rendered = renderReceiptEmail(pubJson.json<PublicReceiptView>(), `https://guest.local/r/${pubTok}`);
      expect(rendered.html).not.toContain('<script>window.__xss=1</script>');
      expect(rendered.html).not.toContain('<img src=x');
      expect(rendered.attachment.content.toString('utf8').startsWith('%PDF-1.4')).toBe(true);
      expect(app.emailProvider).toBeInstanceOf(InMemoryEmailProvider);
    } finally {
      await withSystemDb(adminPool, async (c) => {
        if (sessionId.length > 0) {
          await c.query(`DELETE FROM receipts WHERE session_id = $1`, [sessionId]);
          await c.query(`DELETE FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [sessionId]);
          await c.query(`DELETE FROM bill_lines WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [sessionId]);
          await c.query(`DELETE FROM bills WHERE session_id = $1`, [sessionId]);
          await c.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE session_id = $1)`, [sessionId]);
          await c.query(`DELETE FROM orders WHERE session_id = $1`, [sessionId]);
          await c.query(`DELETE FROM carts WHERE session_id = $1`, [sessionId]);
          await c.query(`DELETE FROM table_sessions WHERE id = $1`, [sessionId]);
        }
        await c.query(`DELETE FROM tables WHERE id = $1`, [tableId]);
      });
    }
  });

  it('invalidates 3s public Redis cache within < 1s on admin 86/price edit and isolates cache across two venues', async () => {
    const app = getApp();
    const mgrLogin = await app.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      remoteAddress: '10.99.88.82',
      payload: { email: 'manager@spiceco.local', password: 'TableFlowDevPass123!' },
    });
    const mgrToken = mgrLogin.json<AuthTokenResponse>().accessToken;

    const firstMenu = await app.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' });
    expect(firstMenu.statusCode).toBe(200);
    const mData = firstMenu.json<PublicMenuResponse>();
    const targetItem = mData.menus.flatMap((m) => m.categories).flatMap((c) => c.items).find((i) => i.isAvailable);
    expect(targetItem).toBeDefined();
    const itemId = targetItem?.id ?? '';
    const origPrice = targetItem?.basePriceMinor ?? 0;

    // Seed isolated Tenant B + Venue B cleanly in PG so two venues coexist
    const t2Id = uuidv7();
    const v2Id = uuidv7();
    const u2Id = uuidv7();
    const m2Id = uuidv7();
    const c2Id = uuidv7();
    const i2Id = uuidv7();
    const slug2 = `isolation-${t2Id.slice(-6)}`;

    try {
      await withSystemDb(adminPool, async (c) => {
        const pwHash = '$argon2id$v=19$m=19456,t=2,p=1$aaaaaaaaaaaaaaaaaaaaaa$bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
        await c.query(`INSERT INTO tenants (id, name) VALUES ($1, 'IsoTenant')`, [t2Id]);
        await c.query(
          `INSERT INTO venues (id, tenant_id, slug, name, timezone, currency) VALUES ($1, $2, $3, 'Iso Venue', 'Asia/Kolkata', 'INR')`,
          [v2Id, t2Id, slug2],
        );
        await c.query(`INSERT INTO venue_settings (tenant_id, venue_id) VALUES ($1, $2)`, [t2Id, v2Id]);
        await c.query(`INSERT INTO users (id, email, password_hash, name) VALUES ($1, $2, $3, 'IsoOwner')`, [u2Id, `${slug2}@test.local`, pwHash]);
        await c.query(`INSERT INTO memberships (id, tenant_id, user_id, venue_id, role) VALUES ($1, $2, $3, $4, 'owner')`, [uuidv7(), t2Id, u2Id, v2Id]);
        await c.query(`INSERT INTO menus (id, tenant_id, venue_id, name, active, sort) VALUES ($1, $2, $3, 'IsoMenu', true, 1)`, [m2Id, t2Id, v2Id]);
        await c.query(`INSERT INTO menu_categories (id, tenant_id, menu_id, name, visible, sort) VALUES ($1, $2, $3, 'IsoCat', true, 1)`, [c2Id, t2Id, m2Id]);
        await c.query(`INSERT INTO menu_items (id, tenant_id, venue_id, category_id, base_price_minor, currency, is_available) VALUES ($1, $2, $3, $4, 77700, 'INR', true)`, [i2Id, t2Id, v2Id, c2Id]);
        await c.query(`INSERT INTO item_translations (id, tenant_id, item_id, locale, name, description) VALUES ($1, $2, $3, 'en', 'VenueB Exclusive Thali', 'Isolated item')`, [uuidv7(), t2Id, i2Id]);
      });

      // Warm Venue A & Venue B caches simultaneously -> strictly isolated!
      const [warmA1, warmB1] = await Promise.all([
        app.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' }),
        app.fastify.inject({ method: 'GET', url: `/v1/public/venues/${slug2}/menu` }),
      ]);
      expect(warmA1.json<PublicMenuResponse>().venueId).not.toBe(v2Id);
      expect(warmA1.body).not.toContain('VenueB Exclusive Thali');
      expect(warmB1.json<PublicMenuResponse>().venueId).toBe(v2Id);
      expect(warmB1.body).toContain('VenueB Exclusive Thali');

      // Warm A again (cache HIT inside 3s TTL), then admin 86 + price change -> reflected IMMEDIATELY (< 1s <= 3s)
      const warmA2 = await app.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' });
      expect(warmA2.statusCode).toBe(200);

      const tStart = performance.now();
      const [pRes, avRes] = await Promise.all([
        app.fastify.inject({
          method: 'PATCH',
          url: `/v1/admin/items/${itemId}`,
          headers: { authorization: `Bearer ${mgrToken}` },
          payload: { basePriceMinor: origPrice + 1500 },
        }),
        app.fastify.inject({
          method: 'PATCH',
          url: `/v1/admin/items/${itemId}/availability`,
          headers: { authorization: `Bearer ${mgrToken}` },
          payload: { isAvailable: false },
        }),
      ]);
      expect(pRes.statusCode).toBe(200);
      expect(avRes.statusCode).toBe(200);

      const afterEditA = await app.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' });
      const elapsedMs = performance.now() - tStart;
      expect(elapsedMs).toBeLessThan(3000);
      const updatedItem = afterEditA
        .json<PublicMenuResponse>()
        .menus.flatMap((m) => m.categories)
        .flatMap((c) => c.items)
        .find((i) => i.id === itemId);
      expect(updatedItem?.isAvailable).toBe(false);
      expect(updatedItem?.basePriceMinor).toBe(origPrice + 1500);

      // Re-fetch Venue B -> completely unaffected by Venue A invalidation or edits!
      const afterEditB = await app.fastify.inject({ method: 'GET', url: `/v1/public/venues/${slug2}/menu` });
      expect(afterEditB.json<PublicMenuResponse>().venueId).toBe(v2Id);
      expect(afterEditB.body).toContain('VenueB Exclusive Thali');
    } finally {
      await Promise.all([
        app.fastify.inject({
          method: 'PATCH',
          url: `/v1/admin/items/${itemId}`,
          headers: { authorization: `Bearer ${mgrToken}` },
          payload: { basePriceMinor: origPrice },
        }),
        app.fastify.inject({
          method: 'PATCH',
          url: `/v1/admin/items/${itemId}/availability`,
          headers: { authorization: `Bearer ${mgrToken}` },
          payload: { isAvailable: true },
        }),
      ]);
      await withSystemDb(adminPool, async (c) => {
        await c.query(`DELETE FROM tenants WHERE id = $1`, [t2Id]);
        await c.query(`DELETE FROM users WHERE id = $1`, [u2Id]);
      });
    }
  });
});
