import { createHmac, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiEnvSchema,
  type AuthTokenResponse,
  type BillView,
  type GuestReceiptStatus,
  type GuestReviewResult,
  parseEnv,
  type PublicReceiptView,
  type StaffReviewAlertView,
  uuidv7,
} from '@tableflow/shared';
import { createPgPool, withSystemDb } from '@tableflow/db';
import type { InMemoryEmailProvider } from '@tableflow/email';
import { buildApp, type BuiltApp } from '../app.js';
import { dispatchReceiptDelivery } from '../routes/receipts-reviews.js';
import { resetTestRateLimits, testRedisConfig } from './test-helpers.js';

const runtimeDbUrl =
  process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow';
const adminDbUrl =
  process.env.DIRECT_DATABASE_URL ?? 'postgresql://tableflow:tableflow@localhost:5432/tableflow';

describe('Phase P8 Receipts (+PDF), Bounce Webhooks, Non-Gated Reviews & Manager Alerts (real Postgres)', () => {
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
      JWT_ACCESS_SECRET: 'p8-test-access-secret-minimum-32-chars-01',
      JWT_REFRESH_SECRET: 'p8-test-refresh-secret-minimum-32-chars-02',
      GUEST_SESSION_SECRET: 'p8-test-guest-secret-minimum-32-chars-03',
      QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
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

  it('queues encrypted receipt emails, renders /v1/r/:token HTML/PDF, tracks bounces, resends, awards review points once, never gates Google link, and alerts manager on <= 3 stars', async () => {
    const app = getApp();
    const floorsRes = await app.fastify.inject({
      method: 'GET',
      url: '/v1/admin/floors',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const floors = floorsRes.json<{ venueId: string; floors: Array<{ id: string }> }>();
    const venueId = floors.venueId;
    const floorId = floors.floors[0]?.id ?? '';
    const code = `R${uuidv7().slice(-4).toUpperCase()}`;

    await withSystemDb(adminPool, async (client) => {
      await client.query(`UPDATE venues SET google_place_id = 'ChIJSpiceCoPlaceId' WHERE id = $1`, [
        venueId,
      ]);
    });

    const tblRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/admin/tables',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { venueId, floorId, code, label: `Receipt ${code}`, seats: 4 },
    });
    const tableId = tblRes.json<{ id: string }>().id;
    const qrRes = await app.fastify.inject({
      method: 'POST',
      url: `/v1/admin/tables/${tableId}/qr/rotate`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const sig = new URL(qrRes.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';

    const joinRes = await app.fastify.inject({
      method: 'POST',
      url: '/v1/guest/sessions/resolve',
      payload: { venueSlug: 'spiceco', tableCode: code, k: sig, displayName: 'Meera' },
    });
    const sessionId = joinRes.json<{ sessionId: string; participantId: string; guestToken: string }>().sessionId;
    const guestToken = joinRes.json<{ guestToken: string }>().guestToken;

    let guestProfileId: string | null = null;
    try {
      const menuRes = await app.fastify.inject({ method: 'GET', url: '/v1/public/venues/spiceco/menu' });
      const simpleItem = menuRes
        .json<{
          menus: Array<{
            categories: Array<{
              items: Array<{ id: string; modifierGroupIds: Array<unknown>; variants: Array<unknown> }>;
            }>;
          }>;
        }>()
        .menus.flatMap((m) => m.categories)
        .flatMap((c) => c.items)
        .find((i) => i.modifierGroupIds.length === 0 && i.variants.length === 0);
      expect(simpleItem).toBeDefined();

      await app.fastify.inject({
        method: 'PUT',
        url: '/v1/guest/cart/items',
        headers: { authorization: `Bearer ${guestToken}` },
        payload: { itemId: simpleItem?.id, variantId: null, modifierIds: [], qty: 1 },
      });
      const orderRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/orders',
        headers: { authorization: `Bearer ${guestToken}` },
        payload: { ageConfirmed: false },
      });
      const orderId = orderRes.json<{ id: string }>().id;
      await app.fastify.inject({
        method: 'POST',
        url: `/v1/orders/${orderId}/confirm`,
        headers: { authorization: `Bearer ${waiterToken}` },
        payload: {},
      });

      const billRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/guest/bill',
        headers: { authorization: `Bearer ${guestToken}` },
      });
      const bill = billRes.json<BillView>();
      const payRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/bill/payments/intent',
        headers: { authorization: `Bearer ${guestToken}` },
        payload: { method: 'card', mode: 'pay_all', billVersion: bill.version },
      });
      const pRef = payRes.json<{ payment: { providerRef: string } }>().payment.providerRef;
      await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/mock',
        payload: { eventId: `evt_p8_${uuidv7()}`, type: 'payment.captured', providerRef: pRef, status: 'captured' },
      });

      // Set guest receipt email in Hindi locale -> encrypts PII & queues receipt
      const setEmailRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/receipt-email',
        headers: { authorization: `Bearer ${guestToken}` },
        payload: { email: 'Meera.Guest@example.com', marketingConsent: false, locale: 'hi' },
      });
      expect(setEmailRes.statusCode).toBe(200);
      const rStatus = setEmailRes.json<GuestReceiptStatus>();
      expect(rStatus.hasEmail).toBe(true);
      expect(rStatus.googleReviewUrl).toContain('search.google.com/local/writereview?placeid=ChIJSpiceCoPlaceId');

      // Check GET /v1/guest/receipt matches
      const getRecRes = await app.fastify.inject({
        method: 'GET',
        url: '/v1/guest/receipt',
        headers: { authorization: `Bearer ${guestToken}` },
      });
      expect(getRecRes.statusCode).toBe(200);
      expect(getRecRes.json<GuestReceiptStatus>().receiptId).toBe(rStatus.receiptId);

      // Dispatch email via InMemoryEmailProvider -> verifies Hindi HTML + %PDF-1.4 attachment
      const dispatched = await dispatchReceiptDelivery(
        adminPool,
        { env: parseEnv(ApiEnvSchema, {
          NODE_ENV: 'test',
          DATABASE_URL: runtimeDbUrl,
          ALLOW_DEGRADED_REDIS: 'true',
          JWT_ACCESS_SECRET: 'p8-test-access-secret-minimum-32-chars-01',
          JWT_REFRESH_SECRET: 'p8-test-refresh-secret-minimum-32-chars-02',
          GUEST_SESSION_SECRET: 'p8-test-guest-secret-minimum-32-chars-03',
          QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
          DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
        }), emailProvider: app.emailProvider },
        rStatus.receiptId,
      );
      expect(dispatched.status).toBe('sent');
      expect(dispatched.providerMessageId).toBeTruthy();

      const mem = app.emailProvider as InMemoryEmailProvider;
      const lastMail = mem.sent[mem.sent.length - 1];
      expect(lastMail?.subject).toContain('आपकी रसीद');
      expect(lastMail?.attachments?.[0]?.contentType).toBe('application/pdf');

      // Public /v1/r/:token (JSON + PDF) and forged token -> 404
      const pubJson = await app.fastify.inject({
        method: 'GET',
        url: `/v1/r/${encodeURIComponent(rStatus.receiptToken)}`,
      });
      expect(pubJson.statusCode).toBe(200);
      expect(pubJson.json<PublicReceiptView>().receiptNumber).toBe(rStatus.receiptNumber);
      expect(pubJson.json<PublicReceiptView>().taxIds.gstin).toBe('09AABCS1429B1Z5');

      const pubPdf = await app.fastify.inject({
        method: 'GET',
        url: `/v1/r/${encodeURIComponent(rStatus.receiptToken)}?format=pdf`,
      });
      expect(pubPdf.statusCode).toBe(200);
      expect(pubPdf.headers['content-type']).toContain('application/pdf');
      expect(pubPdf.body.startsWith('%PDF-1.4')).toBe(true);

      const badTokenRes = await app.fastify.inject({
        method: 'GET',
        url: `/v1/r/${encodeURIComponent(rStatus.receiptToken)}tampered`,
      });
      expect(badTokenRes.statusCode).toBe(404);

      // Bounce webhook marks receipt bounced -> cashier resend re-queues it
      const bounceRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/email',
        payload: {
          eventId: `eb_${uuidv7()}`,
          event: 'bounced',
          providerMessageId: dispatched.providerMessageId,
          reason: 'Mailbox unavailable',
        },
      });
      expect(bounceRes.statusCode).toBe(200);
      expect(bounceRes.json<{ updated: boolean }>().updated).toBe(true);

      const resendRes = await app.fastify.inject({
        method: 'POST',
        url: `/v1/cashier/receipts/${rStatus.receiptId}/resend`,
        headers: { authorization: `Bearer ${cashierToken}` },
      });
      expect(resendRes.statusCode).toBe(200);
      expect(resendRes.json<{ status: string }>().status).toBe('queued');

      // Review 2/5 triggers urgent alert + awards 50 loyalty points once + STILL returns non-gated Google link!
      const rev1 = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/reviews',
        headers: { authorization: `Bearer ${guestToken}` },
        payload: { rating: 2, comment: 'Dal arrived lukewarm' },
      });
      expect(rev1.statusCode).toBe(200);
      const rev1Data = rev1.json<GuestReviewResult>();
      expect(rev1Data.rating).toBe(2);
      expect(rev1Data.lowRatingUrgentAlert).toBe(true);
      expect(rev1Data.pointsAwarded).toBe(50);
      expect(rev1Data.googleReviewUrl).toContain('ChIJSpiceCoPlaceId');

      // Re-submitting review on same session does NOT double-award points
      const rev2 = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/reviews',
        headers: { authorization: `Bearer ${guestToken}` },
        payload: { rating: 2, comment: 'Updated comment' },
      });
      expect(rev2.json<GuestReviewResult>().pointsAwarded).toBe(0);

      // Private feedback & Google CTA tracking
      const fbRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/feedback',
        headers: { authorization: `Bearer ${guestToken}` },
        payload: { category: 'food', message: 'Please warm the platter plates', contactOk: true },
      });
      expect(fbRes.statusCode).toBe(201);

      const clickRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/reviews/google-click',
        headers: { authorization: `Bearer ${guestToken}` },
      });
      expect(clickRes.json<{ tracked: boolean }>().tracked).toBe(true);

      // Manager GET /v1/reviews sees urgent review + private feedback + tracked Google click
      const listRes = await app.fastify.inject({
        method: 'GET',
        url: `/v1/reviews?venueId=${venueId}`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
      expect(listRes.statusCode).toBe(200);
      expect(
        (
          await app.fastify.inject({
            method: 'GET',
            url: `/v1/reviews?venueId=${uuidv7()}`,
            headers: { authorization: `Bearer ${cashierToken}` },
          })
        ).statusCode,
      ).toBe(403);
      const listBody = listRes.json<{
        reviews: StaffReviewAlertView[];
        averageRating: number | null;
        urgentCount: number;
      }>();
      const targetRev = listBody.reviews.find((r) => r.sessionId === sessionId);
      expect(targetRev?.urgent).toBe(true);
      expect(targetRev?.sharedToGoogleClicked).toBe(true);
      expect(targetRev?.privateFeedback).toHaveLength(1);
      expect(listBody.urgentCount).toBeGreaterThanOrEqual(1);

      const profRow = await withSystemDb(adminPool, async (c) => {
        const res = await c.query<{ guest_profile_id: string | null }>(
          `SELECT guest_profile_id FROM session_participants WHERE session_id = $1 LIMIT 1`,
          [sessionId],
        );
        return res.rows[0]?.guest_profile_id ?? null;
      });
      guestProfileId = profRow;

      // Updating existing guest email profile + duplicate/complained/delivered webhooks + dispatch failure backoff + 404/400 guards
      const updEmail = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/receipt-email',
        headers: { authorization: `Bearer ${guestToken}` },
        payload: { email: 'Meera.Guest@example.com', marketingConsent: true, locale: 'en' },
      });
      expect(updEmail.statusCode).toBe(200);

      const memProv = app.emailProvider as InMemoryEmailProvider;
      memProv.failNextSend();
      const failedDispatch = await dispatchReceiptDelivery(
        adminPool,
        {
          env: parseEnv(ApiEnvSchema, {
            NODE_ENV: 'test',
            DATABASE_URL: runtimeDbUrl,
            ALLOW_DEGRADED_REDIS: 'true',
            JWT_ACCESS_SECRET: 'p8-test-access-secret-minimum-32-chars-01',
            JWT_REFRESH_SECRET: 'p8-test-refresh-secret-minimum-32-chars-02',
            GUEST_SESSION_SECRET: 'p8-test-guest-secret-minimum-32-chars-03',
            QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
            DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
          }),
          emailProvider: memProv,
        },
        rStatus.receiptId,
      );
      expect(failedDispatch.status).toBe('queued');

      const missingDispatch = await dispatchReceiptDelivery(
        adminPool,
        {
          env: parseEnv(ApiEnvSchema, {
            NODE_ENV: 'test',
            DATABASE_URL: runtimeDbUrl,
            ALLOW_DEGRADED_REDIS: 'true',
            JWT_ACCESS_SECRET: 'p8-test-access-secret-minimum-32-chars-01',
            JWT_REFRESH_SECRET: 'p8-test-refresh-secret-minimum-32-chars-02',
            GUEST_SESSION_SECRET: 'p8-test-guest-secret-minimum-32-chars-03',
            QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
            DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
          }),
          emailProvider: memProv,
        },
        uuidv7(),
      );
      expect(missingDispatch.status).toBe('queued');

      const dupWhId = `wh_dup_${uuidv7()}`;
      await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/email',
        payload: { eventId: dupWhId, event: 'complained', providerMessageId: dispatched.providerMessageId },
      });
      const dupWhRes = await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/email',
        payload: { eventId: dupWhId, event: 'delivered', providerMessageId: dispatched.providerMessageId },
      });
      expect(dupWhRes.json<{ duplicate: boolean }>().duplicate).toBe(true);
      await app.fastify.inject({
        method: 'POST',
        url: '/v1/webhooks/email',
        payload: { eventId: `wh_del_${uuidv7()}`, event: 'delivered', providerMessageId: dispatched.providerMessageId },
      });

      expect(
        (
          await app.fastify.inject({
            method: 'POST',
            url: `/v1/cashier/receipts/${uuidv7()}/resend`,
            headers: { authorization: `Bearer ${cashierToken}` },
          })
        ).statusCode,
      ).toBe(404);

      // Fresh bill-less session: GET /v1/guest/receipt (auto-insert without email), 400 resend no email, 5-star non-urgent review w/o profile
      const c2 = `E${uuidv7().slice(-4).toUpperCase()}`;
      const t2Res = await app.fastify.inject({
        method: 'POST',
        url: '/v1/admin/tables',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { venueId, floorId, code: c2, label: `Empty ${c2}`, seats: 2 },
      });
      const t2Id = t2Res.json<{ id: string }>().id;
      const qr2 = await app.fastify.inject({
        method: 'POST',
        url: `/v1/admin/tables/${t2Id}/qr/rotate`,
        headers: { authorization: `Bearer ${managerToken}` },
      });
      const sig2 = new URL(qr2.json<{ qrUrl: string }>().qrUrl).searchParams.get('k') ?? '';
      const j2 = await app.fastify.inject({
        method: 'POST',
        url: '/v1/guest/sessions/resolve',
        payload: { venueSlug: 'spiceco', tableCode: c2, k: sig2, displayName: 'Dev' },
      });
      const s2Id = j2.json<{ sessionId: string; guestToken: string }>().sessionId;
      const g2Tok = j2.json<{ guestToken: string }>().guestToken;
      try {
        const r2 = await app.fastify.inject({
          method: 'GET',
          url: '/v1/guest/receipt',
          headers: { authorization: `Bearer ${g2Tok}` },
        });
        expect(r2.statusCode).toBe(200);
        const r2Body = r2.json<GuestReceiptStatus>();
        expect(r2Body.hasEmail).toBe(false);

        expect(
          (
            await app.fastify.inject({
              method: 'GET',
              url: `/v1/r/${encodeURIComponent(r2Body.receiptToken)}`,
            })
          ).statusCode,
        ).toBe(200);
        expect(
          (
            await app.fastify.inject({
              method: 'POST',
              url: `/v1/cashier/receipts/${r2Body.receiptId}/resend`,
              headers: { authorization: `Bearer ${cashierToken}` },
            })
          ).statusCode,
        ).toBe(400);

        const fiveStar = await app.fastify.inject({
          method: 'POST',
          url: '/v1/guest/reviews',
          headers: { authorization: `Bearer ${g2Tok}` },
          payload: { rating: 5 },
        });
        expect(fiveStar.statusCode).toBe(200);
        expect(fiveStar.json<GuestReviewResult>().lowRatingUrgentAlert).toBe(false);
        expect(fiveStar.json<GuestReviewResult>().pointsAwarded).toBe(0);
      } finally {
        await withSystemDb(adminPool, async (client) => {
          await client.query(`DELETE FROM reviews WHERE session_id = $1`, [s2Id]);
          await client.query(`DELETE FROM receipts WHERE session_id = $1`, [s2Id]);
          await client.query(`DELETE FROM table_sessions WHERE id = $1`, [s2Id]);
          await client.query(`DELETE FROM tables WHERE id = $1`, [t2Id]);
        });
      }

      // Signed email webhook verification when RESEND_API_KEY configured
      const mailWebhookSecret = `re_test_${randomBytes(12).toString('hex')}`;
      const hmacApp = await buildApp({
        env: parseEnv(ApiEnvSchema, {
          NODE_ENV: 'test',
          DATABASE_URL: runtimeDbUrl,
          ...testRedisConfig(),
          LOG_LEVEL: 'silent',
          JWT_ACCESS_SECRET: 'p8-test-access-secret-minimum-32-chars-01',
          JWT_REFRESH_SECRET: 'p8-test-refresh-secret-minimum-32-chars-02',
          GUEST_SESSION_SECRET: 'p8-test-guest-secret-minimum-32-chars-03',
          QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
          DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
          RESEND_API_KEY: mailWebhookSecret,
        }),
        skipRealtime: true,
      });
      try {
        const whPayload = { eventId: `wh_sig_${uuidv7()}`, event: 'delivered' as const, providerMessageId: 'nonexistent' };
        expect((await hmacApp.fastify.inject({ method: 'POST', url: '/v1/webhooks/email', payload: whPayload })).statusCode).toBe(401);
        expect(
          (
            await hmacApp.fastify.inject({
              method: 'POST',
              url: '/v1/webhooks/email',
              headers: { 'x-email-webhook-signature': 'deadbeef' },
              payload: whPayload,
            })
          ).statusCode,
        ).toBe(401);
        const goodSig = createHmac('sha256', mailWebhookSecret)
          .update(JSON.stringify(whPayload), 'utf8')
          .digest('hex');
        expect(
          (
            await hmacApp.fastify.inject({
              method: 'POST',
              url: '/v1/webhooks/email',
              headers: { 'x-email-webhook-signature': goodSig },
              payload: whPayload,
            })
          ).statusCode,
        ).toBe(200);
      } finally {
        await hmacApp.close();
      }
    } finally {
      await withSystemDb(adminPool, async (client) => {
        await client.query(`DELETE FROM feedback_private WHERE session_id = $1`, [sessionId]);
        await client.query(`DELETE FROM reviews WHERE session_id = $1`, [sessionId]);
        await client.query(`DELETE FROM service_requests WHERE session_id = $1`, [sessionId]);
        await client.query(`DELETE FROM receipts WHERE session_id = $1`, [sessionId]);
        await client.query(`DELETE FROM payments WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [sessionId]);
        await client.query(`DELETE FROM bill_lines WHERE bill_id IN (SELECT id FROM bills WHERE session_id = $1)`, [sessionId]);
        await client.query(`DELETE FROM bills WHERE session_id = $1`, [sessionId]);
        await client.query(`DELETE FROM order_item_modifiers WHERE order_item_id IN (SELECT oi.id FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.session_id = $1)`, [sessionId]);
        await client.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE session_id = $1)`, [sessionId]);
        await client.query(`DELETE FROM carts WHERE session_id = $1`, [sessionId]);
        await client.query(`DELETE FROM table_sessions WHERE id = $1`, [sessionId]);
        await client.query(`DELETE FROM tables WHERE id = $1`, [tableId]);
        if (guestProfileId !== null) {
          await client.query(`UPDATE loyalty_accounts SET points_balance = 0 WHERE guest_profile_id = $1`, [
            guestProfileId,
          ]);
        }
      });
    }
  });
});
