import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  parseEnv,
  uuidv7,
  type AdminDealView,
  type AdminReportResponse,
  type AdminSettingsView,
  type AuthTokenResponse,
  type DealSimulateResponse,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { hashSecret } from '../lib/crypto.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('Phase P10 Admin Completeness, Deals Simulator, Reports/CSV, RBAC & Cross-Tenant Security (real Postgres)', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;
  let ownerToken = '';
  let managerToken = '';
  let cashierToken = '';
  let waiterToken = '';
  let foreignOwnerToken = '';
  let foreignTenantId = '';
  let spiceVenueId = '';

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
      JWT_ACCESS_SECRET: 'p10-test-access-secret-minimum-32-chars-1',
      JWT_REFRESH_SECRET: 'p10-test-refresh-secret-minimum-32-chars-2',
      GUEST_SESSION_SECRET: 'p10-test-guest-secret-minimum-32-chars-3',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });
    built = await buildApp({ env });
    await resetTestRateLimits(built);

    const [oRes, mRes, cRes, wRes] = await Promise.all([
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
        payload: { email: 'cashier@spiceco.local', password: 'TableFlowDevPass123!' },
      }),
      built.fastify.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'waiter1@spiceco.local', password: 'TableFlowDevPass123!' },
      }),
    ]);
    ownerToken = oRes.json<AuthTokenResponse>().accessToken;
    managerToken = mRes.json<AuthTokenResponse>().accessToken;
    cashierToken = cRes.json<AuthTokenResponse>().accessToken;
    waiterToken = wRes.json<AuthTokenResponse>().accessToken;

    // Create a second isolated tenant & owner for negative IDOR / cross-tenant isolation testing
    foreignTenantId = uuidv7();
    const fVenueId = uuidv7();
    const fUserId = uuidv7();
    const fEmail = `foreign.${foreignTenantId.slice(-6)}@example.com`;
    const passHash = await hashSecret('ForeignTenantPass123!');

    await withSystemDb(adminPool, async (client) => {
      await client.query(`INSERT INTO tenants (id, name, status) VALUES ($1, $2, 'active')`, [
        foreignTenantId,
        'Bistro Isolation Test Group',
      ]);
      await client.query(
        `INSERT INTO venues (id, tenant_id, slug, name, timezone, currency) VALUES ($1, $2, $3, $4, 'Asia/Kolkata', 'INR')`,
        [fVenueId, foreignTenantId, `bistro-${foreignTenantId.slice(-6)}`, 'Bistro Sol'],
      );
      await client.query(
        `INSERT INTO venue_settings (venue_id, tenant_id) VALUES ($1, $2)`,
        [fVenueId, foreignTenantId],
      );
      await client.query(
        `INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, 'Foreign Owner', $3)`,
        [fUserId, fEmail, passHash],
      );
      await client.query(
        `INSERT INTO memberships (id, user_id, tenant_id, role, venue_id) VALUES ($1, $2, $3, 'owner', $4)`,
        [uuidv7(), fUserId, foreignTenantId, fVenueId],
      );
    });

    const fLogin = await built.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: fEmail, password: 'ForeignTenantPass123!' },
    });
    foreignOwnerToken = fLogin.json<AuthTokenResponse>().accessToken;

    const settingsRes = await built.fastify.inject({
      method: 'GET',
      url: '/v1/admin/settings',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    spiceVenueId = settingsRes.json<AdminSettingsView>().venueId;
  });

  afterAll(async () => {
    if (foreignTenantId.length > 0) {
      await withSystemDb(adminPool, async (client) => {
        await client.query(`UPDATE tenants SET status = 'archived' WHERE id = $1`, [foreignTenantId]);
      });
    }
    if (built !== undefined) {
      await built.close();
    }
    await pool.end();
    await adminPool.end();
  });

  it('supports Deals CRUD & schedule-aware simulator, Venue Settings audit diff, Analytics & CSV export, and filtered Audit Log', async () => {
    const app = getApp();
    let createdDealId: string | null = null;
    const origSettings = (
      await app.fastify.inject({
        method: 'GET',
        url: '/v1/admin/settings',
        headers: { authorization: `Bearer ${ownerToken}` },
      })
    ).json<AdminSettingsView>();

    try {
      // 1. Seeded Spice & Co. deals visible + happy hour simulation at 17:00 IST (11:30Z)
      const listRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/admin/deals',
        headers: { authorization: `Bearer ${managerToken}` },
      });
      expect(listRes.statusCode).toBe(200);
      expect(listRes.json<{ deals: AdminDealView[] }>().deals.length).toBeGreaterThanOrEqual(2);

      const createRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/deals',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: {
          venueId: spiceVenueId,
          name: 'P10 Stackable Chai BOGO',
          type: 'bogo',
          rule: { buyQty: 1, getQty: 1, category: 'Beverages', discountBps: 10000 },
          schedule: { always: true },
          stackable: true,
          priority: 10,
        },
      });
      expect(createRes.statusCode).toBe(201);
      createdDealId = createRes.json<AdminDealView>().id;

      const patchRes = await app.fastify.inject({
        method: 'PATCH',
        url: `/v1/admin/deals/${createdDealId}`,
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { name: 'P10 Stackable Chai BOGO v2', priority: 15 },
      });
      expect(patchRes.statusCode).toBe(200);
      expect(patchRes.json<AdminDealView>().priority).toBe(15);

      const simRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/deals/simulate',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: {
          venueId: spiceVenueId,
          at: '2026-11-28T11:30:00.000Z',
          items: [
            {
              itemId: uuidv7(),
              name: 'Masala Chai',
              categoryName: 'Beverages',
              unitPriceMinor: 10000,
              qty: 2,
            },
          ],
        },
      });
      expect(simRes.statusCode).toBe(200);
      const sim = simRes.json<DealSimulateResponse>();
      expect(sim.originalSubtotalMinor).toBe(20000);
      expect(sim.totalDiscountMinor).toBe(10000); // Stackable BOGO applied at top priority
      expect(sim.finalSubtotalMinor).toBe(10000);

      // Delete the temporary test deal and confirm 404 thereafter
      const delRes = await app.fastify.inject({
        method: 'DELETE',
        url: `/v1/admin/deals/${createdDealId}`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
      expect(delRes.statusCode).toBe(200);
      expect(
        (
          await app.fastify.inject({
            method: 'PATCH',
            url: `/v1/admin/deals/${createdDealId}`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { name: 'Nope' },
          })
        ).statusCode,
      ).toBe(404);
      createdDealId = null;

      // 2. Settings PATCH & Google Place ID + Emergency Load-Shed toggle + restore
      const updSet = await app.fastify.inject({
        method: 'PATCH',
        url: '/v1/admin/settings',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          venueId: spiceVenueId,
          googlePlaceId: 'ChIJP10VerifiedPlace',
          features: { ...origSettings.features, loadShed: true },
        },
      });
      expect(updSet.statusCode).toBe(200);
      expect(updSet.json<AdminSettingsView>().googlePlaceId).toBe('ChIJP10VerifiedPlace');
      expect(updSet.json<AdminSettingsView>().features['loadShed']).toBe(true);

      // 3. Reports JSON & audited CSV export
      const repJson = await app.fastify.inject({
        method: 'GET',
        url: `/v1/admin/reports?days=30`,
        headers: { authorization: `Bearer ${cashierToken}` },
      });
      expect(repJson.statusCode).toBe(200);
      expect(repJson.json<AdminReportResponse>().venueId).toBe(spiceVenueId);

      const repCsv = await app.fastify.inject({
        method: 'GET',
        url: `/v1/admin/reports?days=30&format=csv`,
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      expect(repCsv.statusCode).toBe(200);
      expect(repCsv.headers['content-type']).toContain('text/csv');
      expect(repCsv.body).toContain('section,key,count,amount_minor,currency');
      expect(repCsv.body).toContain('summary,gross_sales');

      // 4. Filtered Audit Log contains deal.create & report.export & settings.update
      const auditRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/admin/audit?action=report.export&entity=venue',
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      expect(auditRes.statusCode).toBe(200);
      const auditItems = auditRes.json<{ items: Array<{ action: string; entityId: string | null }> }>().items;
      expect(auditItems.length).toBeGreaterThanOrEqual(1);
      expect(auditItems[0]?.action).toBe('report.export');
    } finally {
      await app.fastify.inject({
        method: 'PATCH',
        url: '/v1/admin/settings',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          venueId: spiceVenueId,
          googlePlaceId: origSettings.googlePlaceId,
          features: origSettings.features,
        },
      });
      if (createdDealId !== null) {
        await withSystemDb(adminPool, async (c) => {
          await c.query(`UPDATE deals SET deleted_at = NOW() WHERE id = $1`, [createdDealId]);
        });
      }
    }
  });

  it('enforces RBAC permission matrix, cross-tenant IDOR isolation (Tenant B cannot touch Spice & Co.), and security headers', async () => {
    const app = getApp();

    // Waiter denied admin settings, deals, reports, audit
    for (const path of ['/v1/admin/settings', '/v1/admin/deals', '/v1/admin/reports', '/v1/admin/audit']) {
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: path,
            headers: { authorization: `Bearer ${waiterToken}` },
          })
        ).statusCode,
      ).toBe(403);
    }

    // Cashier allowed /v1/admin/reports (200) but denied settings/deals/audit (403)
    for (const path of ['/v1/admin/settings', '/v1/admin/deals', '/v1/admin/audit']) {
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: path,
            headers: { authorization: `Bearer ${cashierToken}` },
          })
        ).statusCode,
      ).toBe(403);
    }

    // Tenant B owner passing Tenant A's spiceVenueId gets 404 (RLS + explicit venue ownership guard!)
    expect(
      (
        await app.fastify.inject({
          method: 'GET',
          url: `/v1/admin/settings?venueId=${spiceVenueId}`,
          headers: { authorization: `Bearer ${foreignOwnerToken}` },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.fastify.inject({
          method: 'GET',
          url: `/v1/admin/deals?venueId=${spiceVenueId}`,
          headers: { authorization: `Bearer ${foreignOwnerToken}` },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.fastify.inject({
          method: 'GET',
          url: `/v1/admin/reports?venueId=${spiceVenueId}`,
          headers: { authorization: `Bearer ${foreignOwnerToken}` },
        })
      ).statusCode,
    ).toBe(404);

    // Tenant B cannot see Tenant A's deals or audit entries when querying default scope
    const fDeals = (
      await app.fastify.inject({
        method: 'GET',
        url: '/v1/admin/deals',
        headers: { authorization: `Bearer ${foreignOwnerToken}` },
      })
    ).json<{ deals: AdminDealView[] }>();
    expect(fDeals.deals).toEqual([]);

    // Exercise DELETE 404, full PATCH field overrides, non-empty analytics + speed metrics, and T13 CSV formula neutralization on isolated Tenant B
    expect(
      (
        await app.fastify.inject({
          method: 'DELETE',
          url: `/v1/admin/deals/${uuidv7()}`,
          headers: { authorization: `Bearer ${foreignOwnerToken}` },
        })
      ).statusCode,
    ).toBe(404);

    const fSet = (
      await app.fastify.inject({
        method: 'GET',
        url: '/v1/admin/settings',
        headers: { authorization: `Bearer ${foreignOwnerToken}` },
      })
    ).json<AdminSettingsView>();
    const fDealCreated = (
      await app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/deals',
        headers: { authorization: `Bearer ${foreignOwnerToken}` },
        payload: {
          name: 'Temp Deal',
          type: 'percent',
          rule: { percentOff: 10 },
        },
      })
    ).json<AdminDealView>();
    await app.fastify.inject({
      method: 'PATCH',
      url: `/v1/admin/deals/${fDealCreated.id}`,
      headers: { authorization: `Bearer ${foreignOwnerToken}` },
      payload: {
        name: 'Temp Deal Updated',
        type: 'amount',
        rule: { amountOffMinor: 1000 },
        schedule: { always: true },
        stackable: true,
        priority: 5,
        activeFrom: '2026-01-01T00:00:00.000Z',
        activeTo: '2027-01-01T00:00:00.000Z',
        autoApply: false,
      },
    });
    await app.fastify.inject({
      method: 'PATCH',
      url: '/v1/admin/settings',
      headers: { authorization: `Bearer ${foreignOwnerToken}` },
      payload: {
        name: 'Bistro Sol Updated',
        timezone: 'Asia/Kolkata',
        defaultLocale: 'hi',
        supportedLocales: ['en', 'hi'],
        brandTheme: { primary: '#0f172a' },
        receiptFooter: 'Thanks for dining!',
        googlePlaceId: 'ChIJBistroSol',
        features: { wifi: false },
        orderMode: 'auto_accept',
        sessionJoinMode: 'staff_code',
        maxOpenOrdersPerSession: 8,
        orderCooldownS: 10,
        serviceChargeBps: 500,
        tipPresetsBps: [500, 1000],
        tipDefaultBps: 500,
        taxMode: 'inclusive',
        rounding: 'nearest_unit',
        wifiGate: 'after_payment',
        idleSessionMinutes: 120,
        paymentMethodsEnabled: ['card', 'cash', 'upi'],
      },
    });

    const fFloorId = uuidv7();
    const fTableId = uuidv7();
    const fSessId = uuidv7();
    const fOrdId = uuidv7();
    const fBillId = uuidv7();
    const fPayId = uuidv7();
    await withSystemDb(adminPool, async (client) => {
      await client.query(`INSERT INTO floors (id, tenant_id, venue_id, name) VALUES ($1, $2, $3, 'Main')`, [
        fFloorId,
        foreignTenantId,
        fSet.venueId,
      ]);
      await client.query(`INSERT INTO tables (id, tenant_id, floor_id, venue_id, code, label) VALUES ($1, $2, $3, $4, 'B01', 'Bistro 1')`, [
        fTableId,
        foreignTenantId,
        fFloorId,
        fSet.venueId,
      ]);
      await client.query(`INSERT INTO table_sessions (id, tenant_id, venue_id, table_id, code, status) VALUES ($1, $2, $3, $4, '9001', 'closed')`, [
        fSessId,
        foreignTenantId,
        fSet.venueId,
        fTableId,
      ]);
      await client.query(
        `INSERT INTO orders (id, tenant_id, session_id, venue_id, number, business_date, round_no, status, placed_at, confirmed_at, subtotal_minor)
         VALUES ($1, $2, $3, $4, '#B001', CURRENT_DATE, 1, 'completed', NOW() - INTERVAL '30 seconds', NOW(), 25000)`,
        [fOrdId, foreignTenantId, fSessId, fSet.venueId],
      );
      await client.query(
        `INSERT INTO order_items (id, tenant_id, venue_id, order_id, item_id, name_snapshot, unit_price_minor, tax_rate_bps, tax_inclusive, qty, line_total_minor, fired_at, ready_at)
         VALUES ($1, $2, $3, $4, $5, '=CMD("calc"), Chai', 25000, 500, false, 1, 25000, NOW() - INTERVAL '120 seconds', NOW())`,
        [uuidv7(), foreignTenantId, fSet.venueId, fOrdId, uuidv7()],
      );
      await client.query(
        `INSERT INTO bills (id, tenant_id, venue_id, session_id, subtotal_minor, tip_minor, total_minor, paid_minor, balance_minor, status)
         VALUES ($1, $2, $3, $4, 25000, 1000, 26250, 27250, 0, 'paid')`,
        [fBillId, foreignTenantId, fSet.venueId, fSessId],
      );
      await client.query(
        `INSERT INTO payments (id, tenant_id, venue_id, bill_id, method, provider, amount_minor, tip_minor, status, idempotency_key)
         VALUES ($1, $2, $3, $4, 'card', 'mock', 26250, 1000, 'captured', $5)`,
        [fPayId, foreignTenantId, fSet.venueId, fBillId, `p10-pay-${fPayId}`],
      );
      await client.query(
        `INSERT INTO service_requests (id, tenant_id, venue_id, session_id, table_id, type, status, created_at, acknowledged_at)
         VALUES ($1, $2, $3, $4, $5, 'water', 'resolved', NOW() - INTERVAL '20 seconds', NOW())`,
        [uuidv7(), foreignTenantId, fSet.venueId, fSessId, fTableId],
      );
      await client.query(
        `INSERT INTO reviews (id, tenant_id, venue_id, session_id, rating, comment) VALUES ($1, $2, $3, $4, 4, 'Nice')`,
        [uuidv7(), foreignTenantId, fSet.venueId, fSessId],
      );
    });

    const fRep = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/reports?days=30',
      headers: { authorization: `Bearer ${foreignOwnerToken}` },
    });
    expect(fRep.statusCode).toBe(200);
    const fRepJson = fRep.json<AdminReportResponse>();
    expect(fRepJson.speedOfService.avgAcceptSeconds).not.toBeNull();
    expect(fRepJson.speedOfService.avgTicketSeconds).not.toBeNull();
    expect(fRepJson.speedOfService.avgWaiterAckSeconds).not.toBeNull();
    expect(fRepJson.reviews.avgRating).toBe(4);
    expect(fRepJson.paymentMix).toHaveLength(1);
    expect(fRepJson.dailySales).toHaveLength(1);
    expect(fRepJson.topItems).toHaveLength(1);

    const fCsv = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/reports?days=30&format=csv',
      headers: { authorization: `Bearer ${foreignOwnerToken}` },
    });
    expect(fCsv.statusCode).toBe(200);
    // T13: CSV formula injection neutralized with leading apostrophe & properly RFC4180 quoted
    expect(fCsv.body).toContain(`"'=CMD(""calc""), Chai"`);

    const fAudit = (
      await app.fastify.inject({
        method: 'GET',
        url: '/v1/admin/audit?entityId=' + fSet.venueId,
        headers: { authorization: `Bearer ${foreignOwnerToken}` },
      })
    ).json<{ items: Array<{ entityId: string | null }> }>();
    expect(fAudit.items.some((a) => a.entityId === spiceVenueId)).toBe(false);

    // Verify security headers via @fastify/helmet on API responses
    const health = await app.fastify.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    expect(health.headers['x-frame-options']).toBeDefined();
  });
});
