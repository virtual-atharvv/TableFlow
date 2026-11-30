import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  parseEnv,
  uuidv7,
  type AuthTokenResponse,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { buildApp, type BuiltApp } from '../app.js';
import { formatEscPosTicket, InMemoryPrinterAdapter } from '../lib/printer.js';
import { invalidatePublicVenueCache } from '../lib/public-cache.js';
import { InMemoryPushTransport } from '../lib/push.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('Step 2 Gap Closures: Sequential Receipts, Walk-out, Merge Bill, EOD Cash, Privacy, CSV Import, Courses, QR PDF, Printer & Web Push', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);
  const printerAdapter = new InMemoryPrinterAdapter();
  const pushTransport = new InMemoryPushTransport();

  let built: BuiltApp | undefined;
  let managerToken = '';
  let waiterToken = '';
  let cashierToken = '';
  let venueId = '';
  let floorId = '';
  let simpleItemId = '';
  let simpleItemPriceMinor = 0;
  let isoTenantId = '';
  let isoVenueId = '';
  let isoManagerToken = '';

  const getApp = (): BuiltApp => {
    if (built === undefined) {
      throw new Error('App not initialized');
    }
    return built;
  };

  async function openTableAndOrder(items: Array<{ itemId: string; qty: number; course?: number }>) {
    const app = getApp();
    const code = `G${uuidv7().slice(-4).toUpperCase()}`;
    const tblRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/tables',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId, floorId, code, label: `Gap ${code}`, seats: 4 },
    });
    expect(tblRes.statusCode).toBe(201);
    const tableId = tblRes.json<{ id: string }>().id;

    const qrRes = await app.fastify.inject({
      method: 'POST',
      url: `/v1/admin/tables/${tableId}/qr/rotate`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(qrRes.statusCode).toBe(200);
    const sig = new URL(qrRes.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';

    const joinRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'Gap Guest', partySize: 2 },
    });
    expect(joinRes.statusCode).toBe(200);
    const { sessionId, guestToken } = joinRes.json<{ sessionId: string; guestToken: string }>();

    const staffOrderRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/orders',
      headers: {
        authorization: `Bearer ${waiterToken}`,
        'idempotency-key': uuidv7(),
      },
      payload: {
        tableId,
        items: items.map((it) => ({ itemId: it.itemId, qty: it.qty, course: it.course ?? 1 })),
        autoFire: false,
      },
    });
    expect(staffOrderRes.statusCode).toBe(201);
    const orderId = staffOrderRes.json<{ orderId: string }>().orderId;

    return { tableId, code, sessionId, guestToken, orderId };
  }

  beforeAll(async () => {
    const env = parseEnv(ApiEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: runtimeDbUrl,
      ...testRedisConfig(),
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'step2-gap-access-secret-minimum-32-chars',
      JWT_REFRESH_SECRET: 'step2-gap-refresh-secret-minimum-32-chars',
      GUEST_SESSION_SECRET: 'step2-gap-guest-secret-minimum-32-chars',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      VAPID_PUBLIC_KEY: 'BTestVapidPublicKey0123456789abcdefghijklmnopqrstuvwxyz',
    });
    built = await buildApp({ env, printerAdapter, pushTransport });
    await resetTestRateLimits(built);

    const [mLogin, wLogin, cLogin] = await Promise.all([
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
      built.fastify.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'cashier@spiceco.local', password: 'TableFlowDevPass123!' },
      }),
    ]);
    managerToken = mLogin.json<AuthTokenResponse>().accessToken;
    waiterToken = wLogin.json<AuthTokenResponse>().accessToken;
    cashierToken = cLogin.json<AuthTokenResponse>().accessToken;

    const floorsRes = await built.fastify.inject({
      method: 'GET',
      url: '/v1/admin/floors',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const floorsData = floorsRes.json<{ venueId: string; floors: Array<{ id: string }> }>();
    venueId = floorsData.venueId;
    floorId = floorsData.floors[0]?.id ?? '';

    await withSystemDb(adminPool, async (c) => {
      await c.query(`DELETE FROM item_translations WHERE item_id IN (SELECT id FROM menu_items WHERE sku LIKE 'CSV-%')`);
      await c.query(`DELETE FROM menu_items WHERE sku LIKE 'CSV-%'`);
    });
    await invalidatePublicVenueCache(built.redis, pool, venueId);

    const menuRes = await built.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' });
    const menuData = menuRes.json<{
      menus: Array<{
        categories: Array<{
          items: Array<{
            id: string;
            sku: string | null;
            isAvailable: boolean;
            requiresAgeCheck: boolean;
            basePriceMinor: number;
            modifierGroupIds: unknown[];
            variants: unknown[];
          }>;
        }>;
      }>;
    }>();
    const item = menuData.menus
      .flatMap((m) => m.categories)
      .flatMap((c) => c.items)
      .find(
        (i) =>
          i.isAvailable &&
          !i.requiresAgeCheck &&
          i.modifierGroupIds.length === 0 &&
          i.variants.length === 0 &&
          !(i.sku ?? '').startsWith('CSV-'),
      );
    if (item === undefined) {
      throw new Error('Expected at least one available simple seeded menu item');
    }
    simpleItemId = item.id;
    simpleItemPriceMinor = item.basePriceMinor;

    isoTenantId = uuidv7();
    isoVenueId = uuidv7();
    const isoUserId = uuidv7();
    const isoEmail = `iso-mgr-${isoTenantId.slice(-6)}@spiceco.local`;
    await withSystemDb(adminPool, async (c) => {
      await c.query(`INSERT INTO tenants (id, name) VALUES ($1, 'ISO Gap Tenant')`, [isoTenantId]);
      await c.query(`INSERT INTO venues (id, tenant_id, slug, name, currency) VALUES ($1, $2, $3, 'ISO Gap Venue', 'INR')`, [
        isoVenueId,
        isoTenantId,
        `iso-gap-${isoTenantId.slice(-6)}`,
      ]);
      const menuId = uuidv7();
      const catId = uuidv7();
      await c.query(`INSERT INTO menus (id, tenant_id, venue_id, name, sort) VALUES ($1, $2, $3, 'Main', 0)`, [
        menuId,
        isoTenantId,
        isoVenueId,
      ]);
      await c.query(`INSERT INTO menu_categories (id, tenant_id, menu_id, name, sort) VALUES ($1, $2, $3, 'Mains', 0)`, [
        catId,
        isoTenantId,
        menuId,
      ]);
      const pwRes = await c.query<{ password_hash: string }>(
        `SELECT password_hash FROM users WHERE email = 'manager@spiceco.local' LIMIT 1`,
      );
      const pwHash = pwRes.rows[0]?.password_hash ?? '';
      await c.query(`INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, 'ISO Mgr', $3)`, [
        isoUserId,
        isoEmail,
        pwHash,
      ]);
      await c.query(
        `INSERT INTO memberships (id, tenant_id, user_id, venue_id, role, section_ids) VALUES ($1, $2, $3, $4, 'manager', '{}')`,
        [uuidv7(), isoTenantId, isoUserId, isoVenueId],
      );
    });
    const isoLogin = await built.fastify.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: isoEmail, password: 'TableFlowDevPass123!' },
    });
    expect(isoLogin.statusCode).toBe(200);
    isoManagerToken = isoLogin.json<AuthTokenResponse>().accessToken;
    await invalidatePublicVenueCache(built.redis, pool, venueId);
  });

  afterAll(async () => {
    await withSystemDb(adminPool, async (c) => {
      await c.query(`DELETE FROM push_subscriptions WHERE endpoint LIKE 'https://push.test.local/%'`);
      if (isoTenantId.length > 0) {
        await c.query(`UPDATE tenants SET status = 'archived' WHERE id = $1`, [isoTenantId]);
      }
    }).catch(() => undefined);
    if (built !== undefined) {
      await built.close();
    }
    await pool.end();
    await adminPool.end();
  });

  it('issues monotonic per-venue per-year sequential receipt numbers (RCP-YYYY-000001) and preserves guest privacy export/erase workflows', async () => {
    const app = getApp();

    // Two paid sessions -> sequential receipt numbers strictly increment by 1
    const settleAndGetReceipt = async (email: string) => {
      const s = await openTableAndOrder([{ itemId: simpleItemId, qty: 1 }]);
      const conf = await app.fastify.inject({
        method: 'POST',
        url: `/v1/orders/${s.orderId}/confirm`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: {},
      });
      expect(conf.statusCode).toBe(200);

      const billRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/guest/bill',
        headers: { authorization: `Bearer ${s.guestToken}` },
      });
      const bill = billRes.json<{ id: string; version: number; balanceMinor: number }>();

      const payRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: {
          authorization: `Bearer ${s.guestToken}`,
          'idempotency-key': uuidv7(),
        },
        payload: {
          billVersion: bill.version,
          mode: 'pay_all',
          method: 'card',
          tipMinor: 0,
        },
      });
      expect(payRes.statusCode).toBe(201);
      const providerRef = payRes.json<{ payment: { providerRef: string } }>().payment.providerRef;

      const whRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/mock',
        payload: {
          eventId: `evt_step2_${uuidv7()}`,
          type: 'payment.captured',
          providerRef,
          status: 'captured',
        },
      });
      expect(whRes.statusCode).toBe(200);

      const emailRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/receipt-email',
        headers: { authorization: `Bearer ${s.guestToken}` },
        payload: { email, marketingConsent: true, locale: 'en' },
      });
      expect(emailRes.statusCode).toBe(200);
      return { session: s, receiptNumber: emailRes.json<{ receiptNumber: string }>().receiptNumber };
    };

    const r1 = await settleAndGetReceipt('privacy.one@example.com');
    const r2 = await settleAndGetReceipt('privacy.two@example.com');

    const m1 = /^RCP-(\d{4})-(\d{6})$/.exec(r1.receiptNumber);
    const m2 = /^RCP-(\d{4})-(\d{6})$/.exec(r2.receiptNumber);
    expect(m1).not.toBeNull();
    expect(m2).not.toBeNull();
    expect(m1?.[1]).toBe(m2?.[1]);
    expect(Number(m2?.[2])).toBe(Number(m1?.[2]) + 1);

    // Self-service GDPR export decrypts guest email + orders
    const exp1 = await app.fastify.inject({
      method: 'GET',
      url: '/v1/guest/privacy/export',
      headers: { authorization: `Bearer ${r1.session.guestToken}` },
    });
    expect(exp1.statusCode).toBe(200);
    const expBody = exp1.json<{
      participant: { displayName: string };
      profile: { email: string | null } | null;
      orders: Array<{ id: string }>;
    }>();
    expect(expBody.participant.displayName).toBe('Gap Guest');
    expect(expBody.profile?.email).toBe('privacy.one@example.com');
    expect(expBody.orders).toHaveLength(1);

    // Self-service erase wipes PII while leaving immutable receipt numbers untouched
    const eraseRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/privacy/erase',
      headers: { authorization: `Bearer ${r1.session.guestToken}` },
    });
    expect(eraseRes.statusCode).toBe(200);
    expect(eraseRes.json<{ erased: boolean; clearedReceiptEmails: number }>().erased).toBe(true);
    expect(eraseRes.json<{ clearedReceiptEmails: number }>().clearedReceiptEmails).toBeGreaterThanOrEqual(1);

    const exp2 = await app.fastify.inject({
      method: 'GET',
      url: '/v1/guest/privacy/export',
      headers: { authorization: `Bearer ${r1.session.guestToken}` },
    });
    expect(exp2.statusCode).toBe(200);
    expect(exp2.json<{ participant: { displayName: string }; profile: { email: string | null } | null }>().participant.displayName).toBe(
      'Deleted Guest',
    );
    expect(exp2.json<{ profile: { email: string | null } | null }>().profile?.email).toBeNull();
  });

  it('handles course hold/fire, ESC/POS PrinterAdapter formatting, QR PDF sheet, and menu CSV import', async () => {
    const app = getApp();
    printerAdapter.printed.length = 0;

    // 1. Course Hold & Fire + PrinterAdapter dispatch
    const s = await openTableAndOrder([
      { itemId: simpleItemId, qty: 1, course: 1 },
      { itemId: simpleItemId, qty: 2, course: 2 },
    ]);

    const confHold = await app.fastify.inject({
      method: 'POST',
      url: `/v1/orders/${s.orderId}/confirm`,
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: { holdCourses: [2] },
    });
    expect(confHold.statusCode).toBe(200);
    expect(confHold.json<{ firedItemCount: number }>().firedItemCount).toBe(1);
    expect(printerAdapter.printed.length).toBe(1);
    expect(printerAdapter.printed[0]?.ticket.items.every((i) => i.course === 1)).toBe(true);

    // Fire next held course (course 2)
    const fireC2 = await app.fastify.inject({
      method: 'POST',
      url: `/v1/orders/${s.orderId}/courses/fire`,
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: {},
    });
    expect(fireC2.statusCode).toBe(200);
    expect(fireC2.json<{ course: number; firedItemCount: number }>().course).toBe(2);
    expect(fireC2.json<{ firedItemCount: number }>().firedItemCount).toBe(1);
    expect(printerAdapter.printed.length).toBe(2);
    expect(printerAdapter.printed[1]?.ticket.items[0]?.course).toBe(2);

    const lastTicket = printerAdapter.printed[1]?.ticket;
    expect(lastTicket).toBeDefined();
    if (lastTicket !== undefined) {
      const escpos = formatEscPosTicket(lastTicket).toString('utf8');
      expect(escpos).toContain('\x1b@');
      expect(escpos).toContain('[C2]');
      expect(escpos).toContain('\x1dV\x00');
    }

    // Firing again when no pending course remains -> 409
    const fireEmpty = await app.fastify.inject({
      method: 'POST',
      url: `/v1/orders/${s.orderId}/courses/fire`,
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: {},
    });
    expect(fireEmpty.statusCode).toBe(409);

    // 2. QR PDF sheet
    const pdfRes = await app.fastify.inject({
      method: 'GET',
      url: `/v1/admin/qr/sheet?venueId=${venueId}&format=pdf`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(pdfRes.statusCode).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(pdfRes.rawPayload.toString('utf8', 0, 8)).toBe('%PDF-1.4');
    expect(pdfRes.body).toContain(s.code);
    expect(pdfRes.body).toContain('%%EOF');

    // 3. Menu CSV import (create + update by SKU) in isolated venue + bad CSV validation
    const skuCode = `CSV-${uuidv7().slice(-5).toUpperCase()}`;
    const imp1 = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/catalog/import',
      headers: { authorization: `Bearer ${isoManagerToken}` },
      payload: {
        venueId: isoVenueId,
        csv: `sku,name,base_price_minor,currency,is_vegetarian,is_available\n${skuCode},=Imported Paneer,29500,INR,true,true\n`,
      },
    });
    expect(imp1.statusCode).toBe(200);
    expect(imp1.json<{ createdCount: number; updatedCount: number }>()).toMatchObject({
      createdCount: 1,
      updatedCount: 0,
    });

    const imp2 = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/catalog/import',
      headers: { authorization: `Bearer ${isoManagerToken}` },
      payload: {
        venueId: isoVenueId,
        csv: `sku,name,base_price_minor,currency,is_vegetarian,is_available\n${skuCode},Imported Paneer Deluxe,31500,INR,true,true\n`,
      },
    });
    expect(imp2.statusCode).toBe(200);
    expect(imp2.json<{ createdCount: number; updatedCount: number }>()).toMatchObject({
      createdCount: 0,
      updatedCount: 1,
    });

    const expCsv = await app.fastify.inject({
      method: 'GET',
      url: `/v1/admin/catalog/export?venueId=${isoVenueId}`,
      headers: { authorization: `Bearer ${isoManagerToken}` },
    });
    expect(expCsv.statusCode).toBe(200);
    expect(expCsv.body).toContain(`${skuCode},Imported Paneer Deluxe,31500,INR,true,true`);

    const badImp = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/catalog/import',
      headers: { authorization: `Bearer ${isoManagerToken}` },
      payload: { venueId: isoVenueId, csv: 'sku,name,base_price_minor\nBAD1,Nope,-50\n' },
    });
    expect(badImp.statusCode).toBe(400);
  });

  it('supports walk-out ABANDONED reporting, merge shared bill syncing, cashier EOD cash variance, and staff Web Push dispatch', async () => {
    const app = getApp();
    pushTransport.sent.length = 0;

    // 1. Walk-out ABANDONED flow + Admin report accuracy
    const sWalk = await openTableAndOrder([{ itemId: simpleItemId, qty: 2 }]);
    await app.fastify.inject({
      method: 'POST',
      url: `/v1/orders/${sWalk.orderId}/confirm`,
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: {},
    });

    // Waiter lacks BILL_VOID permission -> 403
    const forbidWalk = await app.fastify.inject({
      method: 'POST',
      url: `/v1/sessions/${sWalk.sessionId}/abandon`,
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: { reason: 'Table walked out without settling' },
    });
    expect(forbidWalk.statusCode).toBe(403);

    // Manager marks walk-out -> session abandoned, loss recorded, table dirty
    const walkRes = await app.fastify.inject({
      method: 'POST',
      url: `/v1/sessions/${sWalk.sessionId}/abandon`,
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { reason: 'Walked out after dessert' },
    });
    expect(walkRes.statusCode).toBe(200);
    const walkBody = walkRes.json<{ status: string; walkoutLossMinor: number }>();
    expect(walkBody.status).toBe('abandoned');
    expect(walkBody.walkoutLossMinor).toBeGreaterThanOrEqual(simpleItemPriceMinor * 2);

    const rptRes = await app.fastify.inject({
      method: 'GET',
      url: `/v1/admin/reports?venueId=${venueId}&days=1`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(rptRes.statusCode).toBe(200);
    const rpt = rptRes.json<{
      summary: { abandonedSessionsCount?: number; walkoutLossMinor?: number; abandonedBillsCount: number };
    }>();
    expect(rpt.summary.abandonedSessionsCount).toBeGreaterThanOrEqual(1);
    expect(rpt.summary.abandonedBillsCount).toBe(rpt.summary.abandonedSessionsCount);
    expect(rpt.summary.walkoutLossMinor).toBeGreaterThanOrEqual(walkBody.walkoutLossMinor);

    // 2. Table merge updates destination shared bill & voids unpaid source bill
    const srcSess = await openTableAndOrder([{ itemId: simpleItemId, qty: 1 }]);
    const dstSess = await openTableAndOrder([{ itemId: simpleItemId, qty: 1 }]);
    await Promise.all([
      app.fastify.inject({
        method: 'POST',
        url: `/v1/orders/${srcSess.orderId}/confirm`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: {},
      }),
      app.fastify.inject({
        method: 'POST',
        url: `/v1/orders/${dstSess.orderId}/confirm`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: {},
      }),
    ]);

    // Generate bill on source first so we prove source bill gets voided cleanly
    const srcBillBefore = await app.fastify.inject({
      method: 'GET',
      url: '/v1/guest/bill',
      headers: { authorization: `Bearer ${srcSess.guestToken}` },
    });
    expect(srcBillBefore.statusCode).toBe(200);
    const srcBillId = srcBillBefore.json<{ id: string }>().id;

    const mergeRes = await app.fastify.inject({
      method: 'POST',
      url: `/v1/sessions/${srcSess.sessionId}/merge`,
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: { targetSessionId: dstSess.sessionId },
    });
    expect(mergeRes.statusCode).toBe(200);

    const dstBillAfter = await app.fastify.inject({
      method: 'GET',
      url: '/v1/guest/bill',
      headers: { authorization: `Bearer ${dstSess.guestToken}` },
    });
    expect(dstBillAfter.statusCode).toBe(200);
    expect(dstBillAfter.json<{ lines: unknown[]; totalMinor: number }>().lines).toHaveLength(2);
    expect(dstBillAfter.json<{ totalMinor: number }>().totalMinor).toBeGreaterThanOrEqual(
      simpleItemPriceMinor * 2,
    );

    const srcBillRow = await withSystemDb(adminPool, (c) =>
      c.query<{ status: string; balance_minor: string }>(`SELECT status, balance_minor::text FROM bills WHERE id = $1`, [
        srcBillId,
      ]),
    );
    expect(srcBillRow.rows[0]?.status).toBe('void');
    expect(srcBillRow.rows[0]?.balance_minor).toBe('0');

    // 3. Cashier EOD cash reconciliation expected vs counted variance
    const preRecon = await app.fastify.inject({
      method: 'GET',
      url: `/v1/cashier/reconciliation?venueId=${venueId}&hours=24`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(preRecon.statusCode).toBe(200);
    const expectedCashMinor = preRecon.json<{ expectedCashMinor: number }>().expectedCashMinor;
    const countedCashMinor = expectedCashMinor + 500;

    const postRecon = await app.fastify.inject({
      method: 'POST',
      url: '/v1/cashier/reconciliation',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: { venueId, hours: 24, countedCashMinor, notes: 'Float +5.00 over' },
    });
    expect(postRecon.statusCode).toBe(201);
    expect(postRecon.json<{ varianceMinor: number; countedCashMinor: number }>()).toMatchObject({
      countedCashMinor,
      varianceMinor: 500,
    });

    const postGetRecon = await app.fastify.inject({
      method: 'GET',
      url: `/v1/cashier/reconciliation?venueId=${venueId}&hours=24`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(postGetRecon.statusCode).toBe(200);
    expect(postGetRecon.json<{ latestReconciliation: { varianceMinor: number } | null }>().latestReconciliation?.varianceMinor).toBe(
      500,
    );

    // 4. Staff Web Push config, subscribe, service-request dispatch, and unsubscribe
    const pushCfg = await app.fastify.inject({
      method: 'GET',
      url: '/v1/staff/push/config',
      headers: { authorization: `Bearer ${waiterToken}` },
    });
    expect(pushCfg.statusCode).toBe(200);
    expect(pushCfg.json<{ enabled: boolean }>().enabled).toBe(true);

    const endpointUrl = `https://push.test.local/sub/${uuidv7()}`;
    const subRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/staff/push/subscriptions',
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: {
        venueId,
        endpoint: endpointUrl,
        keys: { p256dh: 'BTestP256dhKeyValue0123456789', auth: 'AuthSecret012345' },
      },
    });
    expect(subRes.statusCode).toBe(201);

    const reqRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/service-requests',
      headers: { authorization: `Bearer ${dstSess.guestToken}` },
      payload: { type: 'water', note: 'Still water please' },
    });
    expect(reqRes.statusCode).toBe(201);
    expect(pushTransport.sent.some((m) => m.endpoint === endpointUrl && m.body.includes('water'))).toBe(
      true,
    );

    const unsubRes = await app.fastify.inject({
      method: 'DELETE',
      url: '/v1/staff/push/subscriptions',
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: { endpoint: endpointUrl },
    });
    expect(unsubRes.statusCode).toBe(200);
    expect(unsubRes.json<{ deleted: boolean }>().deleted).toBe(true);
  });
});
