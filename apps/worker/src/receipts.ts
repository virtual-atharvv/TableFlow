import {
  buildGoogleReviewUrl,
  type PaymentMethodName,
  type PublicReceiptView,
  type SupportedLocale,
  uuidv7,
} from '@tableflow/shared';
import { type createPgPool, withSystemDb } from '@tableflow/db';
import {
  decryptAesGcmField,
  renderReceiptEmail,
  signReceiptToken,
  type EmailProvider,
} from '@tableflow/email';

type WorkerPool = ReturnType<typeof createPgPool>;
type WorkerClient = Parameters<Parameters<typeof withSystemDb>[1]>[0];

export interface ProcessReceiptsOptions {
  readonly dataEncryptionKey: string;
  readonly tokenSecret: string;
  readonly guestPublicUrl: string;
  readonly emailProvider: EmailProvider;
  readonly batchSize?: number | undefined;
  readonly maxAttempts?: number | undefined;
}

export async function loadPublicReceiptData(
  client: WorkerClient,
  receiptId: string,
): Promise<PublicReceiptView | null> {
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
    return null;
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

  const locale: SupportedLocale = row.locale === 'hi' ? 'hi' : 'en';

  return {
    receiptId: row.id,
    receiptNumber: row.receipt_number,
    venueName: row.venue_name,
    venueAddress: row.venue_address,
    taxIds: row.tax_ids ?? {},
    receiptFooter: row.receipt_footer,
    currency: row.currency,
    timezone: row.timezone,
    locale,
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

export async function processQueuedReceipts(
  pool: WorkerPool,
  options: ProcessReceiptsOptions,
): Promise<{ processed: number; sent: number; retried: number; failed: number }> {
  const maxAttempts = options.maxAttempts ?? 8;
  const batchSize = options.batchSize ?? 20;

  const jobs = await withSystemDb(pool, async (client) => {
    const res = await client.query<{
      id: string;
      tenant_id: string;
      venue_id: string;
      session_id: string;
      payment_id: string | null;
      email_enc: string;
      attempts: number;
    }>(
      `SELECT id, tenant_id, venue_id, session_id, payment_id, email_enc, attempts
       FROM receipts
       WHERE status = 'queued'
         AND email_enc IS NOT NULL
         AND (next_retry_at IS NULL OR next_retry_at <= NOW())
       ORDER BY created_at ASC
       LIMIT $1`,
      [batchSize],
    );

    const hydrated: Array<{
      id: string;
      tenantId: string;
      venueId: string;
      sessionId: string;
      paymentId: string | null;
      emailEnc: string;
      attempts: number;
      view: PublicReceiptView;
    }> = [];

    for (const row of res.rows) {
      const view = await loadPublicReceiptData(client, row.id);
      if (view !== null) {
        hydrated.push({
          id: row.id,
          tenantId: row.tenant_id,
          venueId: row.venue_id,
          sessionId: row.session_id,
          paymentId: row.payment_id,
          emailEnc: row.email_enc,
          attempts: row.attempts,
          view,
        });
      }
    }
    return hydrated;
  });

  let sent = 0;
  let retried = 0;
  let failed = 0;

  for (const job of jobs) {
    try {
      const toEmail = decryptAesGcmField(job.emailEnc, options.dataEncryptionKey);
      const token = signReceiptToken(job.id, options.tokenSecret, 90);
      const base = options.guestPublicUrl.replace(/\/+$/, '');
      const rendered = renderReceiptEmail(job.view, `${base}/r/${encodeURIComponent(token)}`);

      const sendRes = await options.emailProvider.send({
        to: toEmail,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        attachments: [rendered.attachment],
      });

      await withSystemDb(pool, async (client) => {
        await client.query(
          `UPDATE receipts
           SET status = 'sent',
               provider_message_id = $2,
               sent_at = NOW(),
               last_error = NULL
           WHERE id = $1`,
          [job.id, sendRes.providerMessageId],
        );
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'receipt.sent', $5::jsonb)`,
          [
            uuidv7(),
            job.tenantId,
            job.venueId,
            `session:${job.sessionId}`,
            JSON.stringify({ receiptId: job.id, paymentId: job.paymentId }),
          ],
        );
      });
      sent += 1;
    } catch (err) {
      const nextAttempt = job.attempts + 1;
      const exhausted = nextAttempt >= maxAttempts;
      const backoffSeconds = Math.min(3600, Math.pow(2, nextAttempt) * 15);
      const errMsg = err instanceof Error ? err.message : String(err);

      await withSystemDb(pool, async (client) => {
        await client.query(
          `UPDATE receipts
           SET attempts = $2,
               last_error = $3,
               status = $4,
               next_retry_at = NOW() + ($5 || ' seconds')::interval
           WHERE id = $1`,
          [job.id, nextAttempt, errMsg, exhausted ? 'failed' : 'queued', backoffSeconds],
        );
      });
      if (exhausted) {
        failed += 1;
      } else {
        retried += 1;
      }
    }
  }

  return {
    processed: jobs.length,
    sent,
    retried,
    failed,
  };
}
