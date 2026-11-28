import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AppError,
  buildGoogleReviewUrl,
  ErrorCode,
  GuestFeedbackCreateSchema,
  GuestReceiptEmailSetSchema,
  GuestReceiptStatusSchema,
  GuestReviewCreateSchema,
  GuestReviewResultSchema,
  Permission,
  PublicReceiptViewSchema,
  StaffReviewAlertViewSchema,
  UuidSchema,
  uuidv7,
  type ApiEnv,
  type PaymentMethodName,
  type PublicReceiptView,
  type SupportedLocale,
} from '@tableflow/shared';
import { withSystemDb, withTenantDb } from '@tableflow/db';
import {
  decryptAesGcmField,
  generateReceiptPdfBuffer,
  renderReceiptEmail,
  signReceiptToken,
  verifyReceiptToken,
  type EmailProvider,
} from '@tableflow/email';
import { encryptField, sha256Hex } from '../lib/crypto.js';

export interface ReceiptsReviewsDeps {
  readonly pool: pg.Pool;
  readonly env: ApiEnv;
  readonly emailProvider: EmailProvider;
}

async function resolveVenueIdForStaff(
  client: pg.PoolClient,
  actorVenueId: string | null,
  requestedVenueId: string | undefined,
): Promise<string> {
  if (actorVenueId !== null && requestedVenueId !== undefined && actorVenueId !== requestedVenueId) {
    throw new AppError({
      code: ErrorCode.AUTH_FORBIDDEN,
      httpStatus: 403,
      message: 'Forbidden venue scope',
    });
  }
  const target = requestedVenueId ?? actorVenueId;
  if (target !== null) {
    return target;
  }
  const res = await client.query<{ id: string }>(
    `SELECT id FROM venues ORDER BY created_at ASC LIMIT 1`,
  );
  const first = res.rows[0]?.id;
  if (first === undefined) {
    throw new AppError({
      code: ErrorCode.RESOURCE_NOT_FOUND,
      httpStatus: 404,
      message: 'Venue not found',
    });
  }
  return first;
}

async function ensureSessionReceipt(
  client: pg.PoolClient,
  params: {
    readonly tenantId: string;
    readonly venueId: string;
    readonly sessionId: string;
    readonly locale?: SupportedLocale | undefined;
  },
): Promise<{
  readonly id: string;
  readonly receiptNumber: string;
  readonly status: string;
  readonly hasEmail: boolean;
}> {
  const existing = await client.query<{
    id: string;
    receipt_number: string;
    status: string;
    email_enc: string | null;
  }>(
    `SELECT id, receipt_number, status, email_enc
     FROM receipts
     WHERE session_id = $1
     ORDER BY created_at DESC
     LIMIT 1
     FOR UPDATE`,
    [params.sessionId],
  );
  if (existing.rows[0] !== undefined) {
    const r = existing.rows[0];
    return {
      id: r.id,
      receiptNumber: r.receipt_number,
      status: r.status,
      hasEmail: r.email_enc !== null,
    };
  }

  const latestPay = await client.query<{ id: string }>(
    `SELECT p.id
     FROM payments p
     JOIN bills b ON b.id = p.bill_id
     WHERE b.session_id = $1 AND p.status IN ('captured', 'partially_refunded')
     ORDER BY p.captured_at DESC NULLS LAST
     LIMIT 1`,
    [params.sessionId],
  );

  const recId = uuidv7();
  const receiptNumber = `RCP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${recId
    .slice(-6)
    .toUpperCase()}`;

  await client.query(
    `INSERT INTO receipts (id, tenant_id, venue_id, session_id, payment_id, receipt_number, locale, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued')`,
    [
      recId,
      params.tenantId,
      params.venueId,
      params.sessionId,
      latestPay.rows[0]?.id ?? null,
      receiptNumber,
      params.locale ?? 'en',
    ],
  );

  return {
    id: recId,
    receiptNumber,
    status: 'queued',
    hasEmail: false,
  };
}

export async function loadReceiptViewById(
  client: pg.PoolClient,
  receiptId: string,
): Promise<PublicReceiptView> {
  const recRes = await client.query<{
    id: string;
    receipt_number: string;
    locale: string;
    status: string;
    created_at: Date;
    sent_at: Date | null;
    session_id: string;
    venue_name: string;
    venue_address: string | null;
    tax_ids: Record<string, string> | null;
    receipt_footer: string | null;
    currency: string;
    timezone: string;
    google_place_id: string | null;
    table_code: string;
    table_label: string;
    bill_id: string | null;
    subtotal_minor: string | null;
    discount_minor: string | null;
    service_charge_minor: string | null;
    tax_minor: string | null;
    tip_minor: string | null;
    rounding_minor: string | null;
    total_minor: string | null;
    paid_minor: string | null;
  }>(
    `SELECT r.id, r.receipt_number, r.locale, r.status, r.created_at, r.sent_at, r.session_id,
            v.name AS venue_name, v.address AS venue_address, v.tax_ids, v.receipt_footer,
            v.currency, v.timezone, v.google_place_id,
            t.code AS table_code, t.label AS table_label,
            b.id AS bill_id, b.subtotal_minor, b.discount_minor, b.service_charge_minor,
            b.tax_minor, b.tip_minor, b.rounding_minor, b.total_minor, b.paid_minor
     FROM receipts r
     JOIN venues v ON v.id = r.venue_id
     JOIN table_sessions s ON s.id = r.session_id
     JOIN tables t ON t.id = s.table_id
     LEFT JOIN bills b ON b.session_id = r.session_id
     WHERE r.id = $1`,
    [receiptId],
  );

  const row = recRes.rows[0];
  if (row === undefined) {
    throw new AppError({
      code: ErrorCode.RESOURCE_NOT_FOUND,
      httpStatus: 404,
      message: 'Receipt not found',
    });
  }

  const linesRes =
    row.bill_id !== null
      ? await client.query<{
          description: string;
          qty: number;
          amount_minor: string;
          tax_minor: string;
        }>(
          `SELECT description, qty, amount_minor, tax_minor
           FROM bill_lines
           WHERE bill_id = $1
           ORDER BY id ASC`,
          [row.bill_id],
        )
      : { rows: [] };

  const payRes =
    row.bill_id !== null
      ? await client.query<{
          method: PaymentMethodName;
          amount_minor: string;
          tip_minor: string;
          captured_at: Date | null;
        }>(
          `SELECT method, amount_minor, tip_minor, captured_at
           FROM payments
           WHERE bill_id = $1 AND status IN ('captured', 'partially_refunded')
           ORDER BY created_at ASC`,
          [row.bill_id],
        )
      : { rows: [] };

  return {
    receiptId: row.id,
    receiptNumber: row.receipt_number,
    venueName: row.venue_name,
    venueAddress: row.venue_address,
    taxIds: row.tax_ids ?? {},
    receiptFooter: row.receipt_footer,
    currency: row.currency,
    timezone: row.timezone,
    locale: row.locale === 'hi' ? 'hi' : 'en',
    tableCode: row.table_code,
    tableLabel: row.table_label,
    issuedAt: (row.sent_at ?? row.created_at).toISOString(),
    status: row.status,
    subtotalMinor: Number(row.subtotal_minor ?? '0'),
    discountMinor: Number(row.discount_minor ?? '0'),
    serviceChargeMinor: Number(row.service_charge_minor ?? '0'),
    taxMinor: Number(row.tax_minor ?? '0'),
    tipMinor: Number(row.tip_minor ?? '0'),
    roundingMinor: Number(row.rounding_minor ?? '0'),
    totalMinor: Number(row.total_minor ?? '0'),
    paidMinor: Number(row.paid_minor ?? '0'),
    lines: linesRes.rows.map((l) => ({
      description: l.description,
      qty: l.qty,
      amountMinor: Number(l.amount_minor),
      taxMinor: Number(l.tax_minor),
    })),
    payments: payRes.rows.map((p) => ({
      method: p.method,
      amountMinor: Number(p.amount_minor),
      tipMinor: Number(p.tip_minor),
      capturedAt: p.captured_at?.toISOString() ?? null,
    })),
    googleReviewUrl: buildGoogleReviewUrl(row.google_place_id),
  };
}

export async function dispatchReceiptDelivery(
  pool: pg.Pool,
  deps: { readonly env: ApiEnv; readonly emailProvider: EmailProvider },
  receiptId: string,
): Promise<{ status: 'sent' | 'queued' | 'failed'; providerMessageId: string | null }> {
  const job = await withSystemDb(pool, async (client) => {
    const res = await client.query<{
      id: string;
      tenant_id: string;
      venue_id: string;
      session_id: string;
      payment_id: string | null;
      email_enc: string | null;
      attempts: number;
    }>(
      `SELECT id, tenant_id, venue_id, session_id, payment_id, email_enc, attempts
       FROM receipts WHERE id = $1`,
      [receiptId],
    );
    const row = res.rows[0];
    if (row === undefined || row.email_enc === null) {
      return null;
    }
    const view = await loadReceiptViewById(client, row.id);
    return { row, view };
  });

  if (job === null || job.row.email_enc === null) {
    return { status: 'queued', providerMessageId: null };
  }

  try {
    const to = decryptAesGcmField(job.row.email_enc, deps.env.DATA_ENCRYPTION_KEY);
    const token = signReceiptToken(job.row.id, deps.env.GUEST_SESSION_SECRET, 90);
    const base = deps.env.GUEST_PUBLIC_URL.replace(/\/+$/, '');
    const rendered = renderReceiptEmail(job.view, `${base}/r/${encodeURIComponent(token)}`);
    const res = await deps.emailProvider.send({
      to,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      attachments: [rendered.attachment],
    });

    await withSystemDb(pool, async (client) => {
      await client.query(
        `UPDATE receipts SET status = 'sent', provider_message_id = $2, sent_at = NOW(), last_error = NULL WHERE id = $1`,
        [job.row.id, res.providerMessageId],
      );
      await client.query(
        `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
         VALUES ($1, $2, $3, $4, 'receipt.sent', $5::jsonb)`,
        [
          uuidv7(),
          job.row.tenant_id,
          job.row.venue_id,
          `session:${job.row.session_id}`,
          JSON.stringify({ receiptId: job.row.id, paymentId: job.row.payment_id }),
        ],
      );
    });
    return { status: 'sent', providerMessageId: res.providerMessageId };
  } catch (err) {
    const attempts = job.row.attempts + 1;
    const failed = attempts >= 8;
    const backoffS = Math.min(3600, Math.pow(2, attempts) * 15);
    await withSystemDb(pool, async (client) => {
      await client.query(
        `UPDATE receipts
         SET attempts = $2,
             last_error = $3,
             status = $4,
             next_retry_at = NOW() + ($5 || ' seconds')::interval
         WHERE id = $1`,
        [
          job.row.id,
          attempts,
          err instanceof Error ? err.message : String(err),
          failed ? 'failed' : 'queued',
          backoffS,
        ],
      );
    });
    return { status: failed ? 'failed' : 'queued', providerMessageId: null };
  }
}

export function registerReceiptsReviewRoutes(app: FastifyInstance, deps: ReceiptsReviewsDeps): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // -------------------------------------------------------------------------
  // Guest Receipts & Emails
  // -------------------------------------------------------------------------

  typed.post(
    '/v1/guest/receipt-email',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-receipts'],
        summary: 'Attach encrypted guest email + consent and queue receipt delivery',
        body: GuestReceiptEmailSetSchema,
        response: { 200: GuestReceiptStatusSchema },
      },
    },
    async (request) => {
      const guest = request.guest;
      if (guest === undefined) {
        throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Guest session required' });
      }
      const normalizedEmail = request.body.email.trim().toLowerCase();
      const emailEnc = encryptField(normalizedEmail, deps.env.DATA_ENCRYPTION_KEY);
      const emailBlindIndex = sha256Hex(`${guest.tenantId}:${normalizedEmail}`);
      const locale = request.body.locale ?? 'en';

      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const vRes = await client.query<{ google_place_id: string | null }>(
          `SELECT google_place_id FROM venues WHERE id = $1`,
          [guest.venueId],
        );

        const gpRes = await client.query<{ id: string }>(
          `SELECT id FROM guest_profiles WHERE email_blind_index = $1 LIMIT 1`,
          [emailBlindIndex],
        );
        let profileId = gpRes.rows[0]?.id;
        if (profileId === undefined) {
          profileId = uuidv7();
          await client.query(
            `INSERT INTO guest_profiles (id, tenant_id, email_enc, email_blind_index, marketing_consent, locale)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [profileId, guest.tenantId, emailEnc, emailBlindIndex, request.body.marketingConsent, locale],
          );
        } else {
          await client.query(
            `UPDATE guest_profiles
             SET email_enc = $2,
                 marketing_consent = marketing_consent OR $3,
                 locale = $4,
                 updated_at = NOW()
             WHERE id = $1`,
            [profileId, emailEnc, request.body.marketingConsent, locale],
          );
        }

        await client.query(
          `UPDATE session_participants SET guest_profile_id = $2 WHERE id = $1 AND guest_profile_id IS NULL`,
          [guest.participantId, profileId],
        );

        const rec = await ensureSessionReceipt(client, {
          tenantId: guest.tenantId,
          venueId: guest.venueId,
          sessionId: guest.sessionId,
          locale,
        });

        await client.query(
          `UPDATE receipts
           SET email_enc = $2, locale = $3, status = 'queued', attempts = 0, next_retry_at = NULL
           WHERE id = $1`,
          [rec.id, emailEnc, locale],
        );

        const token = signReceiptToken(rec.id, deps.env.GUEST_SESSION_SECRET, 90);
        return {
          receiptId: rec.id,
          receiptNumber: rec.receiptNumber,
          receiptToken: token,
          receiptPath: `/r/${encodeURIComponent(token)}`,
          status: 'queued',
          hasEmail: true,
          googleReviewUrl: buildGoogleReviewUrl(vRes.rows[0]?.google_place_id),
        };
      });
    },
  );

  typed.get(
    '/v1/guest/receipt',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-receipts'],
        summary: 'Get current session receipt status, token URL, and Google review link',
        response: { 200: GuestReceiptStatusSchema },
      },
    },
    async (request) => {
      const guest = request.guest;
      if (guest === undefined) {
        throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Guest session required' });
      }
      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const vRes = await client.query<{ google_place_id: string | null }>(
          `SELECT google_place_id FROM venues WHERE id = $1`,
          [guest.venueId],
        );
        const rec = await ensureSessionReceipt(client, {
          tenantId: guest.tenantId,
          venueId: guest.venueId,
          sessionId: guest.sessionId,
        });
        const token = signReceiptToken(rec.id, deps.env.GUEST_SESSION_SECRET, 90);
        return {
          receiptId: rec.id,
          receiptNumber: rec.receiptNumber,
          receiptToken: token,
          receiptPath: `/r/${encodeURIComponent(token)}`,
          status: rec.status,
          hasEmail: rec.hasEmail,
          googleReviewUrl: buildGoogleReviewUrl(vRes.rows[0]?.google_place_id),
        };
      });
    },
  );

  typed.get(
    '/v1/r/:token',
    {
      config: { auth: { kind: 'public' } },
      schema: {
        tags: ['public'],
        summary: 'Public 90-day signed receipt page data (JSON or ?format=pdf)',
        params: z.object({ token: z.string().min(10) }),
        querystring: z.object({ format: z.enum(['json', 'pdf']).default('json') }),
        response: { 200: z.union([PublicReceiptViewSchema, z.any()]) },
      },
    },
    async (request, reply) => {
      const receiptId = verifyReceiptToken(request.params.token, deps.env.GUEST_SESSION_SECRET);
      const view = await withSystemDb(deps.pool, (client) => loadReceiptViewById(client, receiptId));

      if (request.query.format === 'pdf') {
        const pdf = generateReceiptPdfBuffer(view);
        reply.header('content-type', 'application/pdf');
        reply.header('content-disposition', `attachment; filename="receipt-${view.receiptNumber}.pdf"`);
        return reply.send(pdf);
      }
      return view;
    },
  );

  typed.post(
    '/v1/cashier/receipts/:id/resend',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.BILL_VIEW] } },
      schema: {
        tags: ['cashier'],
        summary: 'Re-queue email receipt delivery for a diner',
        params: z.object({ id: UuidSchema }),
        response: { 200: z.object({ id: UuidSchema, status: z.string() }) },
      },
    },
    async (request) => {
      const actor = request.actor;
      if (actor === undefined || actor.kind !== 'staff') {
        throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Signed-in staff user required' });
      }
      return withTenantDb(deps.pool, actor.tenantId, async (client) => {
        const res = await client.query<{ id: string; venue_id: string; email_enc: string | null }>(
          `SELECT id, venue_id, email_enc FROM receipts WHERE id = $1 FOR UPDATE`,
          [request.params.id],
        );
        const rec = res.rows[0];
        if (rec === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Receipt not found' });
        }
        if (actor.venueId !== null && actor.venueId !== rec.venue_id) {
          throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden venue scope' });
        }
        if (rec.email_enc === null) {
          throw new AppError({
            code: ErrorCode.VALIDATION_ERROR,
            httpStatus: 400,
            message: 'No recipient email recorded for this receipt',
          });
        }
        await client.query(
          `UPDATE receipts SET status = 'queued', attempts = 0, next_retry_at = NULL, last_error = NULL WHERE id = $1`,
          [rec.id],
        );
        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, ip)
           VALUES ($1, $2, $3, 'user', 'receipt.resend', 'receipt', $4, $5)`,
          [uuidv7(), actor.tenantId, actor.userId, rec.id, request.ip],
        );
        return { id: rec.id, status: 'queued' };
      });
    },
  );

  typed.post(
    '/v1/webhooks/email',
    {
      config: { auth: { kind: 'public' } },
      schema: {
        tags: ['webhooks'],
        summary: 'Email delivery/bounce/complaint webhook handler',
        body: z.object({
          eventId: z.string().min(1),
          event: z.enum(['bounced', 'complained', 'delivered']),
          providerMessageId: z.string().min(1),
          reason: z.string().optional(),
        }),
        response: {
          200: z.object({
            received: z.boolean(),
            duplicate: z.boolean(),
            updated: z.boolean(),
          }),
        },
      },
    },
    async (request) => {
      if (deps.env.RESEND_API_KEY !== undefined && deps.env.RESEND_API_KEY.length > 0) {
        const sigHeader = request.headers['x-email-webhook-signature'];
        if (typeof sigHeader !== 'string' || sigHeader.length === 0) {
          throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Missing webhook signature' });
        }
        const expected = createHmac('sha256', deps.env.RESEND_API_KEY)
          .update(JSON.stringify(request.body), 'utf8')
          .digest('hex');
        const a = Buffer.from(sigHeader, 'utf8');
        const b = Buffer.from(expected, 'utf8');
        if (a.length !== b.length || !timingSafeEqual(a, b)) {
          throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Invalid webhook signature' });
        }
      }

      return withSystemDb(deps.pool, async (client) => {
        const dedupe = await client.query<{ id: string }>(
          `INSERT INTO webhook_events (id, provider, event_id, type, payload)
           VALUES ($1, 'email', $2, $3, $4::jsonb)
           ON CONFLICT (provider, event_id) DO NOTHING
           RETURNING id`,
          [uuidv7(), request.body.eventId, request.body.event, JSON.stringify(request.body)],
        );
        if (dedupe.rows[0] === undefined) {
          return { received: true, duplicate: true, updated: false };
        }

        const nextStatus =
          request.body.event === 'bounced'
            ? 'bounced'
            : request.body.event === 'complained'
              ? 'complained'
              : 'sent';
        const upd = await client.query(
          `UPDATE receipts
           SET status = $2,
               last_error = COALESCE($3, last_error)
           WHERE provider_message_id = $1`,
          [request.body.providerMessageId, nextStatus, request.body.reason ?? null],
        );

        await client.query(`UPDATE webhook_events SET processed_at = NOW() WHERE id = $1`, [
          dedupe.rows[0].id,
        ]);
        return {
          received: true,
          duplicate: false,
          updated: (upd.rowCount ?? 0) > 0,
        };
      });
    },
  );

  // -------------------------------------------------------------------------
  // Guest Reviews, Private Feedback & Manager Alerts (Zero Review-Gating)
  // -------------------------------------------------------------------------

  typed.post(
    '/v1/guest/reviews',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-reviews'],
        summary: 'Submit 1-5 star table rating, trigger manager alert on <= 3 stars, always return Google review link',
        body: GuestReviewCreateSchema,
        response: { 200: GuestReviewResultSchema },
      },
    },
    async (request) => {
      const guest = request.guest;
      if (guest === undefined) {
        throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Guest session required' });
      }

      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const vRes = await client.query<{ google_place_id: string | null }>(
          `SELECT google_place_id FROM venues WHERE id = $1`,
          [guest.venueId],
        );

        const reviewId = uuidv7();
        const upsertRes = await client.query<{ id: string; comment: string | null }>(
          `INSERT INTO reviews (id, tenant_id, venue_id, session_id, rating, comment)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (session_id) DO UPDATE
             SET rating = EXCLUDED.rating,
                 comment = COALESCE(EXCLUDED.comment, reviews.comment)
           RETURNING id, comment`,
          [
            reviewId,
            guest.tenantId,
            guest.venueId,
            guest.sessionId,
            request.body.rating,
            request.body.comment ?? null,
          ],
        );
        const saved = upsertRes.rows[0] ?? { id: reviewId, comment: request.body.comment ?? null };

        // Award loyalty points once per session if participant has a guest profile
        let pointsAwarded = 0;
        const pRes = await client.query<{ guest_profile_id: string | null }>(
          `SELECT guest_profile_id FROM session_participants WHERE id = $1`,
          [guest.participantId],
        );
        const profileId = pRes.rows[0]?.guest_profile_id;
        if (profileId !== null && profileId !== undefined) {
          const accRes = await client.query<{ id: string }>(
            `SELECT id FROM loyalty_accounts WHERE guest_profile_id = $1`,
            [profileId],
          );
          let accountId = accRes.rows[0]?.id;
          if (accountId === undefined) {
            accountId = uuidv7();
            await client.query(
              `INSERT INTO loyalty_accounts (id, tenant_id, guest_profile_id)
               VALUES ($1, $2, $3)
               ON CONFLICT (guest_profile_id) DO NOTHING`,
              [accountId, guest.tenantId, profileId],
            );
            const reread = await client.query<{ id: string }>(
              `SELECT id FROM loyalty_accounts WHERE guest_profile_id = $1`,
              [profileId],
            );
            accountId = reread.rows[0]?.id ?? accountId;
          }

          const ledgerIns = await client.query<{ id: string }>(
            `INSERT INTO loyalty_ledger (id, tenant_id, account_id, delta, reason, ref_id)
             VALUES ($1, $2, $3, 50, 'review', $4)
             ON CONFLICT (account_id, reason, ref_id) DO NOTHING
             RETURNING id`,
            [uuidv7(), guest.tenantId, accountId, guest.sessionId],
          );
          if (ledgerIns.rows[0] !== undefined) {
            pointsAwarded = 50;
            const updAcc = await client.query<{ points_balance: number }>(
              `UPDATE loyalty_accounts
               SET points_balance = points_balance + 50,
                   lifetime_points = lifetime_points + 50,
                   updated_at = NOW()
               WHERE id = $1
               RETURNING points_balance`,
              [accountId],
            );
            await client.query(
              `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
               VALUES ($1, $2, $3, $4, 'reward.points_changed', $5::jsonb)`,
              [
                uuidv7(),
                guest.tenantId,
                guest.venueId,
                `session:${guest.sessionId}`,
                JSON.stringify({
                  accountId,
                  delta: 50,
                  balance: updAcc.rows[0]?.points_balance ?? 50,
                  reason: 'review',
                }),
              ],
            );
          }
        }

        const lowRatingUrgentAlert = request.body.rating <= 3;
        if (lowRatingUrgentAlert) {
          const openAlert = await client.query<{ id: string }>(
            `SELECT id FROM service_requests
             WHERE session_id = $1 AND type = 'manager' AND status IN ('open', 'acknowledged', 'escalated')
             LIMIT 1`,
            [guest.sessionId],
          );
          if (openAlert.rows[0] === undefined) {
            const alertId = uuidv7();
            const alertNote = `Low rating alert (${request.body.rating}/5)${
              saved.comment !== null ? `: ${saved.comment.slice(0, 120)}` : ''
            }`;
            await client.query(
              `INSERT INTO service_requests (id, tenant_id, venue_id, session_id, table_id, type, note, status)
               VALUES ($1, $2, $3, $4, $5, 'manager', $6, 'open')`,
              [alertId, guest.tenantId, guest.venueId, guest.sessionId, guest.tableId, alertNote],
            );
            await client.query(
              `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
               VALUES ($1, $2, $3, $4, 'service_request.created', $5::jsonb)`,
              [
                uuidv7(),
                guest.tenantId,
                guest.venueId,
                `venue:${guest.venueId}:floor`,
                JSON.stringify({ requestId: alertId, tableId: guest.tableId, type: 'manager' }),
              ],
            );
          }
        }

        return {
          id: saved.id,
          sessionId: guest.sessionId,
          rating: request.body.rating,
          comment: saved.comment,
          pointsAwarded,
          lowRatingUrgentAlert,
          googleReviewUrl: buildGoogleReviewUrl(vRes.rows[0]?.google_place_id),
        };
      });
    },
  );

  typed.post(
    '/v1/guest/reviews/google-click',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-reviews'],
        summary: 'Track non-gated external Google review CTA click',
        response: { 200: z.object({ tracked: z.boolean() }) },
      },
    },
    async (request) => {
      const guest = request.guest;
      if (guest === undefined) {
        throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Guest session required' });
      }
      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const res = await client.query(
          `UPDATE reviews SET shared_to_google_clicked = true WHERE session_id = $1`,
          [guest.sessionId],
        );
        return { tracked: (res.rowCount ?? 0) > 0 };
      });
    },
  );

  typed.post(
    '/v1/guest/feedback',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-reviews'],
        summary: 'Submit private feedback to venue management and trigger floor alert',
        body: GuestFeedbackCreateSchema,
        response: {
          201: z.object({
            id: UuidSchema,
            category: z.string(),
            createdAt: z.string().datetime({ offset: true }),
          }),
        },
      },
    },
    async (request, reply) => {
      const guest = request.guest;
      if (guest === undefined) {
        throw new AppError({ code: ErrorCode.AUTH_UNAUTHORIZED, httpStatus: 401, message: 'Guest session required' });
      }
      const result = await withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const id = uuidv7();
        const ins = await client.query<{ created_at: Date }>(
          `INSERT INTO feedback_private (id, tenant_id, venue_id, session_id, category, message, contact_ok)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING created_at`,
          [
            id,
            guest.tenantId,
            guest.venueId,
            guest.sessionId,
            request.body.category,
            request.body.message,
            request.body.contactOk,
          ],
        );

        const reqId = uuidv7();
        await client.query(
          `INSERT INTO service_requests (id, tenant_id, venue_id, session_id, table_id, type, note, status)
           VALUES ($1, $2, $3, $4, $5, 'manager', $6, 'open')`,
          [
            reqId,
            guest.tenantId,
            guest.venueId,
            guest.sessionId,
            guest.tableId,
            `Private feedback [${request.body.category}]: ${request.body.message.slice(0, 120)}`,
          ],
        );
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'service_request.created', $5::jsonb)`,
          [
            uuidv7(),
            guest.tenantId,
            guest.venueId,
            `venue:${guest.venueId}:floor`,
            JSON.stringify({ requestId: reqId, tableId: guest.tableId, type: 'manager' }),
          ],
        );

        return {
          id,
          category: request.body.category,
          createdAt: (ins.rows[0]?.created_at ?? new Date()).toISOString(),
        };
      });
      return reply.code(201).send(result);
    },
  );

  typed.get(
    '/v1/reviews',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.BILL_VIEW] } },
      schema: {
        tags: ['staff'],
        summary: 'List recent guest ratings, private feedback, and urgent <=3 star manager alerts',
        querystring: z.object({ venueId: UuidSchema.optional() }),
        response: {
          200: z.object({
            reviews: z.array(StaffReviewAlertViewSchema),
            averageRating: z.number().nullable(),
            urgentCount: z.number().int().nonnegative(),
          }),
        },
      },
    },
    async (request) => {
      const actor = request.actor;
      if (actor === undefined || actor.kind !== 'staff') {
        throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Signed-in staff user required' });
      }
      return withTenantDb(deps.pool, actor.tenantId, async (client) => {
        const venueId = await resolveVenueIdForStaff(client, actor.venueId, request.query.venueId);
        const revRes = await client.query<{
          id: string;
          session_id: string;
          table_code: string;
          table_label: string;
          rating: number;
          comment: string | null;
          shared_to_google_clicked: boolean;
          created_at: Date;
        }>(
          `SELECT r.id, r.session_id, t.code AS table_code, t.label AS table_label,
                  r.rating, r.comment, r.shared_to_google_clicked, r.created_at
           FROM reviews r
           JOIN table_sessions s ON s.id = r.session_id
           JOIN tables t ON t.id = s.table_id
           WHERE r.venue_id = $1
           ORDER BY r.created_at DESC
           LIMIT 100`,
          [venueId],
        );

        const fbRes = await client.query<{
          id: string;
          session_id: string;
          category: string;
          message: string;
          contact_ok: boolean;
          created_at: Date;
        }>(
          `SELECT id, session_id, category, message, contact_ok, created_at
           FROM feedback_private
           WHERE venue_id = $1
           ORDER BY created_at DESC
           LIMIT 200`,
          [venueId],
        );

        const fbBySession = new Map<
          string,
          Array<{ id: string; category: string; message: string; contactOk: boolean; createdAt: string }>
        >();
        for (const f of fbRes.rows) {
          const list = fbBySession.get(f.session_id) ?? [];
          list.push({
            id: f.id,
            category: f.category,
            message: f.message,
            contactOk: f.contact_ok,
            createdAt: f.created_at.toISOString(),
          });
          fbBySession.set(f.session_id, list);
        }

        const reviews = revRes.rows.map((r) => ({
          id: r.id,
          sessionId: r.session_id,
          tableCode: r.table_code,
          tableLabel: r.table_label,
          rating: r.rating,
          comment: r.comment,
          sharedToGoogleClicked: r.shared_to_google_clicked,
          urgent: r.rating <= 3,
          createdAt: r.created_at.toISOString(),
          privateFeedback: fbBySession.get(r.session_id) ?? [],
        }));

        const avg =
          reviews.length > 0
            ? Number((reviews.reduce((s, r) => s + r.rating, 0) / reviews.length).toFixed(2))
            : null;
        const urgentCount = reviews.filter((r) => r.urgent).length;
        return { reviews, averageRating: avg, urgentCount };
      });
    },
  );
}
