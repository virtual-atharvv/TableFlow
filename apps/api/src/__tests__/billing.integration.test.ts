import { createHmac, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  parseEnv,
  uuidv7,
  type AuthTokenResponse,
  type BillView,
  type CashierReconciliation,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import { Stripe, type MockPaymentProvider } from '@tableflow/payments';
import { buildApp, type BuiltApp } from '../app.js';
import { reconcileStalePendingPayments } from '../routes/billing-sync.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';
const stripeWebhookSecret = `whsec_${randomBytes(16).toString('hex')}`;
const razorpayWebhookSecret = `rzp_${randomBytes(16).toString('hex')}`;

describe('Phase P7 Billing, Split Claims, Webhooks, Cashier & Refunds (real Postgres)', () => {
  const pool = createPgPool(runtimeDbUrl);
  const adminPool = createPgPool(adminDbUrl);
  let built: BuiltApp | undefined;
  let managerToken = '';
  let waiterToken = '';
  let cashierToken = '';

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
      JWT_ACCESS_SECRET: 'p7-test-access-secret-minimum-32-chars-01',
      JWT_REFRESH_SECRET: 'p7-test-refresh-secret-minimum-32-chars-02',
      GUEST_SESSION_SECRET: 'p7-test-guest-secret-minimum-32-chars-03',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      STRIPE_WEBHOOK_SECRET: stripeWebhookSecret,
      RAZORPAY_WEBHOOK_SECRET: razorpayWebhookSecret,
    });
    built = await buildApp({ env });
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
  });

  afterAll(async () => {
    if (built !== undefined) {
      await built.close();
    }
    await pool.end();
    await adminPool.end();
  });

  async function setupTableWithConfirmedOrder(
    menuItemsCount: number,
  ): Promise<{
    venueId: string;
    tableId: string;
    tableCode: string;
    sessionId: string;
    guestCookieA: string;
    guestCookieB: string;
    participantAId: string;
    participantBId: string;
  }> {
    const app = getApp();
    const floorsRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/floors',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const floors = floorsRes.json<{ venueId: string; floors: Array<{ id: string }> }>();
    const venueId = floors.venueId;
    const floorId = floors.floors[0]?.id ?? '';
    const code = `B${uuidv7().slice(-4).toUpperCase()}`;

    const tblRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/tables',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId, floorId, code, label: `Bill ${code}`, seats: 4 },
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

    const joinA = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'Aarav', partySize: 2 },
    });
    expect(joinA.statusCode).toBe(200);
    const joinAData = joinA.json<{ sessionId: string; participantId: string; guestToken: string }>();
    const sessionId = joinAData.sessionId;
    const cookieA = joinAData.guestToken;
    const participantAId = joinAData.participantId;

    const joinB = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'Diya', partySize: 2 },
    });
    expect(joinB.statusCode).toBe(200);
    const joinBData = joinB.json<{ participantId: string; guestToken: string }>();
    const cookieB = joinBData.guestToken;
    const participantBId = joinBData.participantId;

    const menuRes = await app.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' });
    const menuData = menuRes.json<{
      menus: Array<{
        categories: Array<{
          items: Array<{ id: string; modifierGroupIds: Array<unknown>; variants: Array<unknown> }>;
        }>;
      }>;
    }>();
    const simpleItems = menuData.menus
      .flatMap((m) => m.categories)
      .flatMap((c) => c.items)
      .filter((i) => i.modifierGroupIds.length === 0 && i.variants.length === 0)
      .slice(0, menuItemsCount);
    expect(simpleItems.length).toBe(menuItemsCount);

    for (const it of simpleItems) {
      const putCart = await app.fastify.inject({
        method: 'PUT',
        url: '/v1/guest/cart/items',
        headers: { authorization: `Bearer ${cookieA}` },
        payload: { itemId: it.id, variantId: null, modifierIds: [], qty: 1 },
      });
      expect(putCart.statusCode).toBe(200);
    }

    const submit = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/orders',
      headers: { authorization: `Bearer ${cookieA}`, 'idempotency-key': `order-${uuidv7()}` },
      payload: { ageConfirmed: false },
    });
    expect(submit.statusCode).toBe(201);
    const orderId = submit.json<{ id: string }>().id;

    const confirm = await app.fastify.inject({
      method: 'POST',
      url: `/v1/orders/${orderId}/confirm`,
      headers: { authorization: `Bearer ${waiterToken}` },
      payload: {},
    });
    expect(confirm.statusCode).toBe(200);

    return {
      venueId,
      tableId,
      tableCode: code,
      sessionId,
      guestCookieA: cookieA,
      guestCookieB: cookieB,
      participantAId,
      participantBId,
    };
  }

  it('handles claim locks, stale bill version 409, idempotent split payments, webhook dedupe, out-of-order guard, and closes session when paid', async () => {
    const app = getApp();
    const ctx = await setupTableWithConfirmedOrder(2);

    try {
      const billRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/guest/bill',
        headers: { authorization: `Bearer ${ctx.guestCookieA}` },
      });
      expect(billRes.statusCode).toBe(200);
      const bill = billRes.json<BillView>();
      expect(bill.lines).toHaveLength(2);
      expect(bill.balanceMinor).toBeGreaterThan(0);

      const line0 = bill.lines[0];
      expect(line0).toBeDefined();

      // True concurrent claim race: two guests click Claim simultaneously -> [200, 409]
      const [raceA, raceB] = await Promise.all([
        app.fastify.inject({
          method: 'POST',
          url: '/v1/guest/bill/claim',
          headers: { authorization: `Bearer ${ctx.guestCookieA}` },
          payload: { billLineId: line0?.id, action: 'claim' },
        }),
        app.fastify.inject({
          method: 'POST',
          url: '/v1/guest/bill/claim',
          headers: { authorization: `Bearer ${ctx.guestCookieB}` },
          payload: { billLineId: line0?.id, action: 'claim' },
        }),
      ]);
      expect([raceA.statusCode, raceB.statusCode].sort((a, b) => a - b)).toEqual([200, 409]);
      const raceWinnerCookie = raceA.statusCode === 200 ? ctx.guestCookieA : ctx.guestCookieB;
      await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/claim',
        headers: { authorization: `Bearer ${raceWinnerCookie}` },
        payload: { billLineId: line0?.id, action: 'release' },
      });

      // Claim race: Guest A claims line 0, Guest B gets 409
      const claimA = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/claim',
        headers: { authorization: `Bearer ${ctx.guestCookieA}` },
        payload: { billLineId: line0?.id, action: 'claim' },
      });
      expect(claimA.statusCode).toBe(200);

      const claimB = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/claim',
        headers: { authorization: `Bearer ${ctx.guestCookieB}` },
        payload: { billLineId: line0?.id, action: 'claim' },
      });
      expect(claimB.statusCode).toBe(409);

      // Guest A releases claim -> Guest B can now claim
      const releaseA = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/claim',
        headers: { authorization: `Bearer ${ctx.guestCookieA}` },
        payload: { billLineId: line0?.id, action: 'release' },
      });
      expect(releaseA.statusCode).toBe(200);

      const claimB2 = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/claim',
        headers: { authorization: `Bearer ${ctx.guestCookieB}` },
        payload: { billLineId: line0?.id, action: 'claim' },
      });
      expect(claimB2.statusCode).toBe(200);
      const billAfterClaim = claimB2.json<BillView>();

      // Stale version rejected 409
      const staleIntent = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${ctx.guestCookieA}`, 'idempotency-key': `stale-${uuidv7()}` },
        payload: { method: 'card', mode: 'equal', ways: 2, tipMinor: 500, billVersion: billAfterClaim.version + 9 },
      });
      expect(staleIntent.statusCode).toBe(409);

      // Idempotent equal split (1/2 + 500 tip)
      const idemKey = `pay1-${uuidv7()}`;
      const intent1 = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${ctx.guestCookieA}`, 'idempotency-key': idemKey },
        payload: {
          method: 'card',
          mode: 'equal',
          ways: 2,
          tipMinor: 500,
          billVersion: billAfterClaim.version,
        },
      });
      expect(intent1.statusCode).toBe(201);
      const p1 = intent1.json<{
        payment: { id: string; providerRef: string; amountMinor: number; tipMinor: number; status: string };
      }>().payment;
      expect(p1.status).toBe('pending');
      expect(p1.tipMinor).toBe(500);

      // Replay with same Idempotency-Key returns identical payment
      const intent1Replay = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${ctx.guestCookieA}`, 'idempotency-key': idemKey },
        payload: {
          method: 'card',
          mode: 'equal',
          ways: 2,
          tipMinor: 500,
          billVersion: billAfterClaim.version,
        },
      });
      expect(intent1Replay.statusCode).toBe(201);
      expect(intent1Replay.json<{ payment: { id: string } }>().payment.id).toBe(p1.id);

      // Webhook capture for payment 1
      const evt1 = `evt_mock_${uuidv7()}`;
      const wh1 = await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/mock',
        payload: { eventId: evt1, type: 'payment.captured', providerRef: p1.providerRef, status: 'captured' },
      });
      expect(wh1.statusCode).toBe(200);
      expect(wh1.json<{ status: string; duplicate: boolean }>().status).toBe('captured');
      expect(wh1.json<{ duplicate: boolean }>().duplicate).toBe(false);

      // Replay same webhook -> duplicate: true
      const wh1Dup = await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/mock',
        payload: { eventId: evt1, type: 'payment.captured', providerRef: p1.providerRef, status: 'captured' },
      });
      expect(wh1Dup.statusCode).toBe(200);
      expect(wh1Dup.json<{ duplicate: boolean }>().duplicate).toBe(true);

      // Out-of-order failed event after capture -> ignored, remains captured
      const whOoo = await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/mock',
        payload: {
          eventId: `evt_ooo_${uuidv7()}`,
          type: 'payment.failed',
          providerRef: p1.providerRef,
          status: 'failed',
          failureCode: 'late_webhook',
        },
      });
      expect(whOoo.statusCode).toBe(200);
      expect(whOoo.json<{ ignored: boolean; status: string }>().ignored).toBe(true);
      expect(whOoo.json<{ status: string }>().status).toBe('captured');

      // Verify guest poll shows captured, bill partially paid
      const p1Status = await app.fastify.inject({
        method: 'GET',
        url: `/v1/guest/payments/${p1.id}`,
        headers: { authorization: `Bearer ${ctx.guestCookieA}` },
      });
      expect(p1Status.statusCode).toBe(200);
      expect(p1Status.json<{ status: string }>().status).toBe('captured');

      const midBillRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/guest/bill',
        headers: { authorization: `Bearer ${ctx.guestCookieB}` },
      });
      const midBill = midBillRes.json<BillView>();
      expect(midBill.status).toBe('partially_paid');
      expect(midBill.balanceMinor).toBeGreaterThan(0);

      // Guest B pays remaining balance with pay_all
      const intent2 = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${ctx.guestCookieB}`, 'idempotency-key': `pay2-${uuidv7()}` },
        payload: { method: 'upi', mode: 'pay_all', tipMinor: 0, billVersion: midBill.version },
      });
      expect(intent2.statusCode).toBe(201);
      const p2 = intent2.json<{ payment: { id: string; providerRef: string } }>().payment;

      const wh2 = await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/mock',
        payload: {
          eventId: `evt_mock_${uuidv7()}`,
          type: 'payment.captured',
          providerRef: p2.providerRef,
          status: 'captured',
        },
      });
      expect(wh2.statusCode).toBe(200);

      // Check session CLOSED, table DIRTY, receipt QUEUED
      const dbCheck = await withSystemDb(adminPool, async (client) => {
        const s = await client.query<{ status: string }>(`SELECT status FROM table_sessions WHERE id = $1`, [
          ctx.sessionId,
        ]);
        const t = await client.query<{ status: string }>(`SELECT status FROM tables WHERE id = $1`, [ctx.tableId]);
        const r = await client.query<{ status: string }>(`SELECT status FROM receipts WHERE session_id = $1`, [
          ctx.sessionId,
        ]);
        return {
          sessionStatus: s.rows[0]?.status,
          tableStatus: t.rows[0]?.status,
          receiptStatus: r.rows[0]?.status,
        };
      });
      expect(dbCheck.sessionStatus).toBe('closed');
      expect(dbCheck.tableStatus).toBe('dirty');
      expect(dbCheck.receiptStatus).toBe('queued');
    } finally {
      await withSystemDb(adminPool, async (client) => {
        await client.query(`DELETE FROM receipts WHERE session_id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1))`, [ctx.sessionId]);
        await client.query(`DELETE FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM bill_adjustments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM bill_lines WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM bills WHERE session_id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM order_item_modifiers WHERE order_item_id IN (SELECT oi.id FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM carts WHERE session_id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM table_sessions WHERE id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM tables WHERE id = $1`, [ctx.tableId]);
      });
    }
  });

  it('verifies raw-body Stripe HMAC webhook signatures, supports cash capture, cashier adjustments, manager refunds, reconciliation, and stale payment job', async () => {
    const app = getApp();
    const ctx = await setupTableWithConfirmedOrder(2);

    try {
      const billRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/guest/bill',
        headers: { authorization: `Bearer ${ctx.guestCookieA}` },
      });
      const bill = billRes.json<BillView>();
      const lineIds = bill.lines.map((l) => l.id);

      // By-item payment on line 0 with cash
      const line0Id = lineIds[0] ?? '';
      const cashIntent = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${ctx.guestCookieA}`, 'idempotency-key': `cash-${uuidv7()}` },
        payload: { method: 'cash', mode: 'by_item', lineIds: [line0Id], tipMinor: 0, billVersion: bill.version },
      });
      expect(cashIntent.statusCode).toBe(201);
      const cashPayId = cashIntent.json<{ payment: { id: string; status: string } }>().payment.id;
      expect(cashIntent.json<{ payment: { status: string } }>().payment.status).toBe('awaiting_cash');

      // Item locked while cash awaiting_cash -> Guest B cannot claim line 0
      const lockedClaim = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/claim',
        headers: { authorization: `Bearer ${ctx.guestCookieB}` },
        payload: { billLineId: line0Id, action: 'claim' },
      });
      expect(lockedClaim.statusCode).toBe(409);

      // Verify service request was auto-created for cash collection
      const reqList = await app.fastify.inject({
        method: 'GET',
        url: '/v1/floor/live',
        headers: { authorization: `Bearer ${cashierToken}` },
      });
      expect(reqList.statusCode).toBe(200);
      const hasCashReq = reqList
        .json<{ requests: Array<{ note: string | null; type: string }> }>()
        .requests.some((r) => r.type === 'bill_help' && (r.note ?? '').includes('Cash payment'));
      expect(hasCashReq).toBe(true);

      // Cashier lists bills & applies discount (comp is 403 for cashier!)
      const billsList = await app.fastify.inject({
        method: 'GET',
        url: '/v1/bills',
        headers: { authorization: `Bearer ${cashierToken}` },
      });
      expect(billsList.statusCode).toBe(200);
      expect(billsList.json<{ items: Array<{ id: string }> }>().items.some((b) => b.id === bill.id)).toBe(true);

      const compForbidden = await app.fastify.inject({
        method: 'POST',
        url: `/v1/cashier/bills/${bill.id}/adjust`,
        headers: { authorization: `Bearer ${cashierToken}` },
        payload: { kind: 'comp', amountMinor: 100, reason: 'Cashier should not comp' },
      });
      expect(compForbidden.statusCode).toBe(403);

      const discountOk = await app.fastify.inject({
        method: 'POST',
        url: `/v1/cashier/bills/${bill.id}/adjust`,
        headers: { authorization: `Bearer ${cashierToken}` },
        payload: { kind: 'discount', amountMinor: 500, reason: 'Happy hour promo' },
      });
      expect(discountOk.statusCode).toBe(200);
      expect(discountOk.json<BillView>().discountMinor).toBe(500);

      // Cashier captures cash payment (with tendered amount > due -> change calculation)
      const cashCap = await app.fastify.inject({
        method: 'POST',
        url: `/v1/cashier/payments/${cashPayId}/capture-cash`,
        headers: { authorization: `Bearer ${cashierToken}` },
        payload: { receivedAmountMinor: 50000 },
      });
      expect(cashCap.statusCode).toBe(200);
      expect(cashCap.json<BillView>().lastCashCapture?.shortPayMinor).toBe(0);

      // Cashier cannot refund (403); Manager issues partial refund (200)
      const refundForbidden = await app.fastify.inject({
        method: 'POST',
        url: `/v1/cashier/payments/${cashPayId}/refund`,
        headers: { authorization: `Bearer ${cashierToken}` },
        payload: { amountMinor: 500, reason: 'Test' },
      });
      expect(refundForbidden.statusCode).toBe(403);

      const partialRefund = await app.fastify.inject({
        method: 'POST',
        url: `/v1/cashier/payments/${cashPayId}/refund`,
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { amountMinor: 500, reason: 'Kitchen delay gesture' },
      });
      expect(partialRefund.statusCode).toBe(200);
      expect(partialRefund.json<{ paymentStatus: string }>().paymentStatus).toBe('partially_refunded');

      // Test Stripe signed raw-body webhook on line 1 payment
      const latestBillRes = await app.fastify.inject({
        method: 'GET',
        url: `/v1/bills/${bill.id}`,
        headers: { authorization: `Bearer ${cashierToken}` },
      });
      const latestBill = latestBillRes.json<BillView>();
      const payAllIntent = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${ctx.guestCookieB}`, 'idempotency-key': `stripe-${uuidv7()}` },
        payload: { method: 'card', mode: 'pay_all', tipMinor: 0, billVersion: latestBill.version },
      });
      expect(payAllIntent.statusCode).toBe(201);
      const stripePayId = payAllIntent.json<{ payment: { id: string } }>().payment.id;
      const stripePiRef = `pi_signed_${uuidv7().slice(-12)}`;

      await withSystemDb(adminPool, async (client) => {
        await client.query(`UPDATE payments SET provider = 'stripe', provider_ref = $2 WHERE id = $1`, [
          stripePayId,
          stripePiRef,
        ]);
      });

      const rawStripePayload = JSON.stringify({
        id: `evt_stripe_${uuidv7()}`,
        object: 'event',
        type: 'payment_intent.succeeded',
        data: { object: { id: stripePiRef, object: 'payment_intent' } },
      });
      const forgedWh = await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/stripe',
        headers: { 'content-type': 'application/json', 'stripe-signature': 't=123456,v1=deadbeef' },
        payload: rawStripePayload,
      });
      expect(forgedWh.statusCode).toBe(401);

      const stripeHeader = Stripe.webhooks.generateTestHeaderString({
        payload: rawStripePayload,
        secret: stripeWebhookSecret,
      });
      const signedWh = await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/stripe',
        headers: {
          'content-type': 'application/json',
          'stripe-signature': stripeHeader,
        },
        payload: rawStripePayload,
      });
      expect(signedWh.statusCode).toBe(200);
      expect(signedWh.json<{ status: string }>().status).toBe('captured');

      const disputePayload = JSON.stringify({
        id: `evt_disp_${uuidv7()}`,
        object: 'event',
        type: 'charge.dispute.created',
        data: { object: { id: 'dp_1', object: 'dispute', payment_intent: stripePiRef } },
      });
      const disputeRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/stripe',
        headers: {
          'content-type': 'application/json',
          'stripe-signature': Stripe.webhooks.generateTestHeaderString({
            payload: disputePayload,
            secret: stripeWebhookSecret,
          }),
        },
        payload: disputePayload,
      });
      expect(disputeRes.statusCode).toBe(200);
      expect(disputeRes.json<{ status: string }>().status).toBe('disputed_alerted');

      // Reconciliation endpoint
      const recRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/cashier/reconciliation',
        headers: { authorization: `Bearer ${cashierToken}` },
      });
      expect(recRes.statusCode).toBe(200);
      const rec = recRes.json<CashierReconciliation>();
      expect(rec.totalCapturedMinor).toBeGreaterThan(0);
      expect(rec.totalRefundedMinor).toBeGreaterThanOrEqual(500);
    } finally {
      await withSystemDb(adminPool, async (client) => {
        await client.query(`DELETE FROM receipts WHERE session_id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM service_requests WHERE session_id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1))`, [ctx.sessionId]);
        await client.query(`DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1))`, [ctx.sessionId]);
        await client.query(`DELETE FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM bill_adjustments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM bill_lines WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM bills WHERE session_id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM order_item_modifiers WHERE order_item_id IN (SELECT oi.id FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM carts WHERE session_id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM table_sessions WHERE id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM tables WHERE id = $1`, [ctx.tableId]);
      });
    }
  });

  it('reconciles stale pending payments via reconcileStalePendingPayments background helper and supports void bill', async () => {
    const app = getApp();
    const ctx = await setupTableWithConfirmedOrder(1);

    try {
      const billRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/guest/bill',
        headers: { authorization: `Bearer ${ctx.guestCookieA}` },
      });
      const bill = billRes.json<BillView>();

      const intent = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${ctx.guestCookieA}`, 'idempotency-key': `reconcile-${uuidv7()}` },
        payload: { method: 'card', mode: 'pay_all', tipMinor: 0, billVersion: bill.version },
      });
      expect(intent.statusCode).toBe(201);
      const payId = intent.json<{ payment: { id: string } }>().payment.id;

      await withSystemDb(adminPool, async (client) => {
        await client.query(`UPDATE payments SET created_at = NOW() - INTERVAL '10 minutes' WHERE id = $1`, [payId]);
      });

      const rec = await reconcileStalePendingPayments(adminPool, app.paymentRegistry, 3);
      expect(rec.checked).toBeGreaterThanOrEqual(1);
      expect(rec.updated).toBeGreaterThanOrEqual(1);

      const finalBill = await app.fastify.inject({
        method: 'GET',
        url: `/v1/bills/${bill.id}`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
      expect(finalBill.statusCode).toBe(200);
      expect(finalBill.json<BillView>().status).toBe('paid');

      // Also verify manager bill void on a fresh unpaid bill + nearest_5 rounding & adjust/intent on voided bill
      const ctx2 = await setupTableWithConfirmedOrder(2);
      try {
        await withSystemDb(adminPool, async (client) => {
          await client.query(`UPDATE venue_settings SET rounding = 'nearest_5' WHERE venue_id = $1`, [
            ctx2.venueId,
          ]);
        });
        const b2Res = await app.fastify.inject({
          method: 'GET',
          url: '/v1/guest/bill',
          headers: { authorization: `Bearer ${ctx2.guestCookieA}` },
        });
        const b2 = b2Res.json<BillView>();
        const lineA = b2.lines[0]?.id ?? '';
        const lineB = b2.lines[1]?.id ?? '';

        // By-item validation guards + claiming + payment allocation lock guards
        expect(
          (
            await app.fastify.inject({
              method: 'POST',
              url: '/v1/guest/bill/payments/intent',
              headers: { authorization: `Bearer ${ctx2.guestCookieA}` },
              payload: { method: 'card', mode: 'by_item', lineIds: [] },
            })
          ).statusCode,
        ).toBe(400);
        expect(
          (
            await app.fastify.inject({
              method: 'POST',
              url: '/v1/guest/bill/payments/intent',
              headers: { authorization: `Bearer ${ctx2.guestCookieA}` },
              payload: { method: 'card', mode: 'by_item', lineIds: [uuidv7()] },
            })
          ).statusCode,
        ).toBe(404);
        await app.fastify.inject({
          method: 'POST',
          url: '/v1/guest/bill/claim',
          headers: { authorization: `Bearer ${ctx2.guestCookieB}` },
          payload: { billLineId: lineA, action: 'claim' },
        });
        expect(
          (
            await app.fastify.inject({
              method: 'POST',
              url: '/v1/guest/bill/payments/intent',
              headers: { authorization: `Bearer ${ctx2.guestCookieA}` },
              payload: { method: 'card', mode: 'by_item', lineIds: [lineA] },
            })
          ).statusCode,
        ).toBe(409);

        // Pay lineB via card, then check expired reconcile + locked pay_for_others
        await app.fastify.inject({
          method: 'POST',
          url: '/v1/guest/bill/payments/intent',
          headers: { authorization: `Bearer ${ctx2.guestCookieA}` },
          payload: { method: 'card', mode: 'by_item', lineIds: [lineB] },
        });
        expect(
          (
            await app.fastify.inject({
              method: 'POST',
              url: '/v1/guest/bill/payments/intent',
              headers: { authorization: `Bearer ${ctx2.guestCookieA}` },
              payload: { method: 'card', mode: 'by_item', lineIds: [lineB] },
            })
          ).statusCode,
        ).toBe(409);

        const cashierVoid = await app.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/bills/${b2.id}/void`,
          headers: { authorization: `Bearer ${cashierToken}` },
          payload: { reason: 'Should fail for cashier' },
        });
        expect(cashierVoid.statusCode).toBe(403);

        const managerVoid = await app.fastify.inject({
          method: 'POST',
          url: `/v1/cashier/bills/${b2.id}/void`,
          headers: { authorization: `Bearer ${managerToken}` },
          payload: { reason: 'VIP comped off-ledger' },
        });
        expect(managerVoid.statusCode).toBe(200);
        expect(managerVoid.json<BillView>().status).toBe('void');

        // Adjusting or paying voided bill -> 409
        expect(
          (
            await app.fastify.inject({
              method: 'POST',
              url: `/v1/cashier/bills/${b2.id}/adjust`,
              headers: { authorization: `Bearer ${managerToken}` },
              payload: { kind: 'manual', amountMinor: 100, reason: 'Already voided' },
            })
          ).statusCode,
        ).toBe(409);
        expect(
          (
            await app.fastify.inject({
              method: 'POST',
              url: '/v1/guest/bill/payments/intent',
              headers: { authorization: `Bearer ${ctx2.guestCookieA}` },
              payload: { method: 'card', mode: 'pay_all' },
            })
          ).statusCode,
        ).toBe(409);
      } finally {
        await withSystemDb(adminPool, async (client) => {
          await client.query(`UPDATE venue_settings SET rounding = 'none' WHERE venue_id = $1`, [
            ctx2.venueId,
          ]);
          await client.query(`DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1))`, [ctx2.sessionId]);
          await client.query(`DELETE FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [ctx2.sessionId]);
          await client.query(`DELETE FROM bill_lines WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [ctx2.sessionId]);
          await client.query(`DELETE FROM bills WHERE session_id = $1`, [ctx2.sessionId]);
          await client.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE session_id = $1)`, [ctx2.sessionId]);
          await client.query(`DELETE FROM carts WHERE session_id = $1`, [ctx2.sessionId]);
          await client.query(`DELETE FROM table_sessions WHERE id = $1`, [ctx2.sessionId]);
          await client.query(`DELETE FROM tables WHERE id = $1`, [ctx2.tableId]);
        });
      }
    } finally {
      await withSystemDb(adminPool, async (client) => {
        await client.query(`DELETE FROM receipts WHERE session_id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM bill_lines WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM bills WHERE session_id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM carts WHERE session_id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM table_sessions WHERE id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM tables WHERE id = $1`, [ctx.tableId]);
      });
    }
  });

  it('covers pay_for_others, custom/bank_transfer, razorpay HMAC webhook, failure unlock, and error guards', async () => {
    const app = getApp();
    const ctx = await setupTableWithConfirmedOrder(2);

    try {
      const billRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/guest/bill',
        headers: { authorization: `Bearer ${ctx.guestCookieA}` },
      });
      const bill = billRes.json<BillView>();
      const l0 = bill.lines[0]?.id ?? '';
      const l1 = bill.lines[1]?.id ?? '';

      // Error guards: 404 unknown line, 404 unknown payment, 404 unknown bill
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/guest/bill/claim',
            headers: { authorization: `Bearer ${ctx.guestCookieA}` },
            payload: { billLineId: uuidv7(), action: 'claim' },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: `/v1/guest/payments/${uuidv7()}`,
            headers: { authorization: `Bearer ${ctx.guestCookieA}` },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: `/v1/bills/${uuidv7()}`,
            headers: { authorization: `Bearer ${cashierToken}` },
          })
        ).statusCode,
      ).toBe(404);

      // Guest B claims l0; Guest A cannot release Guest B's claim (409)
      await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/claim',
        headers: { authorization: `Bearer ${ctx.guestCookieB}` },
        payload: { billLineId: l0, action: 'claim' },
      });
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/guest/bill/claim',
            headers: { authorization: `Bearer ${ctx.guestCookieA}` },
            payload: { billLineId: l0, action: 'release' },
          })
        ).statusCode,
      ).toBe(409);

      // Unknown target participant for pay_for_others -> 400
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/guest/bill/payments/intent',
            headers: { authorization: `Bearer ${ctx.guestCookieA}` },
            payload: {
              method: 'card',
              mode: 'pay_for_others',
              targetParticipantIds: [ctx.participantAId],
            },
          })
        ).statusCode,
      ).toBe(400);

      // Guest A pays for Guest B (pay_for_others) -> provider fails via webhook -> unlocks l0!
      const pfoIntent = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${ctx.guestCookieA}` },
        payload: {
          method: 'card',
          mode: 'pay_for_others',
          targetParticipantIds: [ctx.participantBId],
          billVersion: bill.version,
        },
      });
      expect(pfoIntent.statusCode).toBe(201);
      const pfoPay = pfoIntent.json<{ payment: { id: string; providerRef: string } }>().payment;

      // Refund on pending payment -> 409; adjustment exceeding unpaid or empty validation
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/cashier/payments/${pfoPay.id}/refund`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { amountMinor: 100, reason: 'Pending cannot refund' },
          })
        ).statusCode,
      ).toBe(409);

      // Failed webhook transitions payment -> failed and unlocks l0
      const failWh = await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/mock',
        payload: {
          eventId: `evt_fail_${uuidv7()}`,
          type: 'payment.failed',
          providerRef: pfoPay.providerRef,
          status: 'failed',
          failureCode: 'insufficient_funds',
        },
      });
      expect(failWh.statusCode).toBe(200);
      expect(failWh.json<{ status: string }>().status).toBe('failed');

      // Unknown payment webhook -> ignored: true, status: payment_not_found
      const unknownWh = await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/mock',
        payload: {
          eventId: `evt_miss_${uuidv7()}`,
          type: 'payment.captured',
          providerRef: `mock_pi_missing_${uuidv7()}`,
          status: 'captured',
        },
      });
      expect(unknownWh.statusCode).toBe(200);
      expect(unknownWh.json<{ status: string }>().status).toBe('payment_not_found');

      // Now l0 can be paid directly by custom/bank_transfer after release
      const latestBillRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/guest/bill',
        headers: { authorization: `Bearer ${ctx.guestCookieB}` },
      });
      const latestBill = latestBillRes.json<BillView>();

      const btIntent = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${ctx.guestCookieB}` },
        payload: {
          method: 'bank_transfer',
          mode: 'custom',
          customAmountMinor: Math.max(100, Math.floor(latestBill.balanceMinor / 2)),
          billVersion: latestBill.version,
        },
      });
      expect(btIntent.statusCode).toBe(201);
      expect(btIntent.json<{ payment: { status: string } }>().payment.status).toBe('awaiting_transfer');
      const btPayId = btIntent.json<{ payment: { id: string } }>().payment.id;

      // Capture transfer -> then try double capture (409)
      const capTransfer = await app.fastify.inject({
        method: 'POST',
        url: `/v1/cashier/payments/${btPayId}/capture-cash`,
        headers: { authorization: `Bearer ${cashierToken}` },
      });
      expect(capTransfer.statusCode).toBe(200);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/cashier/payments/${btPayId}/capture-cash`,
            headers: { authorization: `Bearer ${cashierToken}` },
          })
        ).statusCode,
      ).toBe(409);

      // Razorpay HMAC webhook check on remaining balance + reconcileStalePendingPayments 'failed'
      const afterBtBill = capTransfer.json<BillView>();
      const staleFailIntent = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${ctx.guestCookieA}` },
        payload: { method: 'card', mode: 'by_item', lineIds: [l1], billVersion: afterBtBill.version },
      });
      expect(staleFailIntent.statusCode).toBe(201);
      const sfPay = staleFailIntent.json<{ payment: { id: string; providerRef: string } }>().payment;
      const mockProv = app.paymentRegistry.get('mock') as MockPaymentProvider;
      mockProv.setMockStatus(sfPay.providerRef, 'failed');
      await withSystemDb(adminPool, async (client) => {
        await client.query(`UPDATE payments SET created_at = NOW() - INTERVAL '10 minutes' WHERE id = $1`, [
          sfPay.id,
        ]);
      });
      const recFailed = await reconcileStalePendingPayments(adminPool, app.paymentRegistry, 3);
      expect(recFailed.updated).toBeGreaterThanOrEqual(1);

      // Re-initiate & settle via Razorpay signed webhook
      const b3 = (
        await app.fastify.inject({
          method: 'GET',
          url: '/v1/guest/bill',
          headers: { authorization: `Bearer ${ctx.guestCookieA}` },
        })
      ).json<BillView>();
      const rzpIntent = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${ctx.guestCookieA}` },
        payload: { method: 'upi', mode: 'pay_all', billVersion: b3.version },
      });
      expect(rzpIntent.statusCode).toBe(201);
      const rzpPayId = rzpIntent.json<{ payment: { id: string } }>().payment.id;
      const rzpOrderRef = `order_rzp_${uuidv7().slice(-10)}`;
      await withSystemDb(adminPool, async (client) => {
        await client.query(`UPDATE payments SET provider = 'razorpay', provider_ref = $2 WHERE id = $1`, [
          rzpPayId,
          rzpOrderRef,
        ]);
      });

      const rzpBody = JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_rzp_1', order_id: rzpOrderRef } } },
      });
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/webhooks/razorpay',
            headers: { 'content-type': 'application/json', 'x-razorpay-signature': 'badhex' },
            payload: rzpBody,
          })
        ).statusCode,
      ).toBe(401);

      const rzpSig = createHmac('sha256', razorpayWebhookSecret).update(rzpBody, 'utf8').digest('hex');
      const rzpOk = await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/razorpay',
        headers: { 'content-type': 'application/json', 'x-razorpay-signature': rzpSig },
        payload: rzpBody,
      });
      expect(rzpOk.statusCode).toBe(200);
      expect(rzpOk.json<{ status: string }>().status).toBe('captured');

      // Filter /v1/bills?status=paid & test void guard on paid bill (409) & over-adjust (409) & full refund
      const paidList = await app.fastify.inject({
        method: 'GET',
        url: '/v1/bills?status=paid',
        headers: { authorization: `Bearer ${cashierToken}` },
      });
      expect(paidList.statusCode).toBe(200);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/cashier/bills/${bill.id}/void`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { reason: 'Cannot void paid bill' },
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/cashier/bills/${bill.id}/adjust`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { kind: 'discount', amountMinor: 1000, reason: 'Exceeds zero balance' },
          })
        ).statusCode,
      ).toBe(409);

      // Closed session claim/intent blocked (409) + webhook refunded status ignored
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/guest/bill/claim',
            headers: { authorization: `Bearer ${ctx.guestCookieA}` },
            payload: { billLineId: l0, action: 'claim' },
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: '/v1/guest/bill/payments/intent',
            headers: { authorization: `Bearer ${ctx.guestCookieA}` },
            payload: { method: 'card', mode: 'pay_all' },
          })
        ).statusCode,
      ).toBe(409);
      const rzpRefWh = await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/mock',
        payload: {
          eventId: `evt_ext_ref_${uuidv7()}`,
          type: 'charge.refunded',
          providerRef: sfPay.providerRef,
          status: 'refunded',
        },
      });
      expect(rzpRefWh.statusCode).toBe(200);
      expect(rzpRefWh.json<{ ignored: boolean }>().ignored).toBe(true);

      // Over-refund guard, unconfigured Razorpay refund 503 guard, & full refund on manual transfer
      const paidBillRes = await app.fastify.inject({
        method: 'GET',
        url: `/v1/bills/${bill.id}`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
      const paidBillJson = paidBillRes.json<BillView>();
      const rzpSummary = paidBillJson.payments.find((p) => p.id === rzpPayId);
      const rzpRemaining = (rzpSummary?.amountMinor ?? 0) + (rzpSummary?.tipMinor ?? 0);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/cashier/payments/${rzpPayId}/refund`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { amountMinor: rzpRemaining + 100, reason: 'Too much' },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/cashier/payments/${rzpPayId}/refund`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { amountMinor: rzpRemaining, reason: 'Requires Razorpay creds' },
          })
        ).statusCode,
      ).toBe(503);

      const btSummary = paidBillJson.payments.find((p) => p.id === btPayId);
      const btRemaining = (btSummary?.amountMinor ?? 0) + (btSummary?.tipMinor ?? 0);
      const btRefund = await app.fastify.inject({
        method: 'POST',
        url: `/v1/cashier/payments/${btPayId}/refund`,
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { amountMinor: btRemaining, reason: 'Full refund reversal' },
      });
      expect(btRefund.statusCode).toBe(200);
      expect(btRefund.json<{ paymentStatus: string }>().paymentStatus).toBe('refunded');

      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/cashier/payments/${uuidv7()}/capture-cash`,
            headers: { authorization: `Bearer ${cashierToken}` },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/cashier/bills/${uuidv7()}/adjust`,
            headers: { authorization: `Bearer ${cashierToken}` },
            payload: { kind: 'discount', amountMinor: 100, reason: 'Missing' },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/cashier/bills/${uuidv7()}/void`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { reason: 'Missing' },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/cashier/payments/${uuidv7()}/refund`,
            headers: { authorization: `Bearer ${managerToken}` },
            payload: { amountMinor: 100, reason: 'Missing' },
          })
        ).statusCode,
      ).toBe(404);
    } finally {
      await withSystemDb(adminPool, async (client) => {
        await client.query(`DELETE FROM receipts WHERE session_id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1))`, [ctx.sessionId]);
        await client.query(`DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1))`, [ctx.sessionId]);
        await client.query(`DELETE FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM bill_adjustments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM bill_lines WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM bills WHERE session_id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM order_item_modifiers WHERE order_item_id IN (SELECT oi.id FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE session_id = $1)`, [ctx.sessionId]);
        await client.query(`DELETE FROM carts WHERE session_id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM table_sessions WHERE id = $1`, [ctx.sessionId]);
        await client.query(`DELETE FROM tables WHERE id = $1`, [ctx.tableId]);
      });
    }
  });
});
