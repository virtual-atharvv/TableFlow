import { formatMinorCurrency } from '@tableflow/shared';
import { type createPgPool, withSystemDb } from '@tableflow/db';
import type { EmailProvider } from '@tableflow/email';

type WorkerPool = ReturnType<typeof createPgPool>;

export interface DailyReportJobOptions {
  readonly emailProvider: EmailProvider;
  readonly venueId?: string | undefined;
  readonly hours?: number | undefined;
  readonly now?: Date | undefined;
}

export interface DailyReportStats {
  readonly venuesProcessed: number;
  readonly emailsSent: number;
  readonly failed: number;
}

/**
 * Generates and emails the daily operational summary (sales, captured revenue,
 * tips, refunds/walkouts, orders & review average) to active owners/managers per venue.
 */
export async function sendDailySummaryReports(
  pool: WorkerPool,
  opts: DailyReportJobOptions,
): Promise<DailyReportStats> {
  const hours = opts.hours ?? 24;
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - hours * 3600_000);

  let venuesProcessed = 0;
  let emailsSent = 0;
  let failed = 0;

  const venueRows = await withSystemDb(pool, async (client) => {
    const res = await client.query<{
      id: string;
      tenant_id: string;
      name: string;
      currency: string;
      timezone: string;
    }>(
      opts.venueId !== undefined
        ? `SELECT id, tenant_id, name, currency, timezone FROM venues WHERE id = $1`
        : `SELECT id, tenant_id, name, currency, timezone FROM venues ORDER BY created_at ASC`,
      opts.venueId !== undefined ? [opts.venueId] : [],
    );
    return res.rows;
  });

  for (const venue of venueRows) {
    venuesProcessed += 1;
    const summaryData = await withSystemDb(pool, async (client) => {
      const [ordersRes, payRes, walkoutRes, revRes, recipientsRes] = await Promise.all([
        client.query<{ orders_count: string; gross_sales_minor: string }>(
          `SELECT COUNT(*) FILTER (WHERE status NOT IN ('cancelled', 'rejected'))::text AS orders_count,
                  COALESCE(SUM(subtotal_minor) FILTER (WHERE status NOT IN ('cancelled', 'rejected')), 0)::text AS gross_sales_minor
           FROM orders
           WHERE venue_id = $1 AND created_at >= $2::timestamptz`,
          [venue.id, since.toISOString()],
        ),
        client.query<{ captured_minor: string; tip_minor: string }>(
          `SELECT COALESCE(SUM(amount_minor), 0)::text AS captured_minor,
                  COALESCE(SUM(tip_minor), 0)::text AS tip_minor
           FROM payments
           WHERE venue_id = $1 AND status IN ('captured', 'partially_refunded') AND created_at >= $2::timestamptz`,
          [venue.id, since.toISOString()],
        ),
        client.query<{ walkout_count: string; walkout_minor: string }>(
          `SELECT COUNT(*) FILTER (WHERE status = 'abandoned')::text AS walkout_count,
                  COALESCE((SELECT SUM(ba.amount_minor) FROM bill_adjustments ba JOIN bills b ON b.id = ba.bill_id WHERE b.venue_id = $1 AND ba.kind = 'walkout' AND ba.created_at >= $2::timestamptz), 0)::text AS walkout_minor
           FROM table_sessions
           WHERE venue_id = $1 AND created_at >= $2::timestamptz`,
          [venue.id, since.toISOString()],
        ),
        client.query<{ cnt: string; avg_rating: string | null }>(
          `SELECT COUNT(*)::text AS cnt, ROUND(AVG(rating)::numeric, 2)::text AS avg_rating
           FROM reviews
           WHERE venue_id = $1 AND created_at >= $2::timestamptz`,
          [venue.id, since.toISOString()],
        ),
        client.query<{ email: string }>(
          `SELECT DISTINCT u.email
           FROM memberships m
           JOIN users u ON u.id = m.user_id
           WHERE m.tenant_id = $1
             AND (m.venue_id IS NULL OR m.venue_id = $2)
             AND m.role IN ('owner', 'manager')
             AND u.status = 'active'`,
          [venue.tenant_id, venue.id],
        ),
      ]);

      return {
        ordersCount: Number(ordersRes.rows[0]?.orders_count ?? '0'),
        grossSalesMinor: Number(ordersRes.rows[0]?.gross_sales_minor ?? '0'),
        capturedMinor: Number(payRes.rows[0]?.captured_minor ?? '0'),
        tipMinor: Number(payRes.rows[0]?.tip_minor ?? '0'),
        walkoutCount: Number(walkoutRes.rows[0]?.walkout_count ?? '0'),
        walkoutMinor: Number(walkoutRes.rows[0]?.walkout_minor ?? '0'),
        reviewCount: Number(revRes.rows[0]?.cnt ?? '0'),
        avgRating: revRes.rows[0]?.avg_rating ?? 'N/A',
        recipients: recipientsRes.rows.map((r) => r.email),
      };
    });

    if (summaryData.recipients.length === 0) {
      continue;
    }

    const dayLabel = now.toISOString().slice(0, 10);
    const subject = `[TableFlow] Daily Summary (${dayLabel}) — ${venue.name}`;
    const capturedFmt = formatMinorCurrency(summaryData.capturedMinor, venue.currency);
    const tipsFmt = formatMinorCurrency(summaryData.tipMinor, venue.currency);
    const grossFmt = formatMinorCurrency(summaryData.grossSalesMinor, venue.currency);
    const walkoutFmt = formatMinorCurrency(summaryData.walkoutMinor, venue.currency);

    const text = [
      `Daily Operational Summary for ${venue.name} (${hours}h ending ${now.toISOString()})`,
      `Orders: ${summaryData.ordersCount} (Order subtotal: ${grossFmt})`,
      `Captured Payments: ${capturedFmt} | Tips: ${tipsFmt}`,
      `Walk-outs: ${summaryData.walkoutCount} (${walkoutFmt})`,
      `Guest Reviews: ${summaryData.reviewCount} (Avg Rating: ${summaryData.avgRating})`,
    ].join('\n');

    const html = `<!doctype html><html><body style="font-family:sans-serif;color:#0f172a">
      <h2>Daily Summary — ${venue.name}</h2>
      <p>Window: last ${hours}h (${dayLabel})</p>
      <ul>
        <li><strong>Orders:</strong> ${summaryData.ordersCount} (${grossFmt})</li>
        <li><strong>Captured Revenue:</strong> ${capturedFmt}</li>
        <li><strong>Tips:</strong> ${tipsFmt}</li>
        <li><strong>Walk-outs:</strong> ${summaryData.walkoutCount} (${walkoutFmt})</li>
        <li><strong>Reviews:</strong> ${summaryData.reviewCount} (avg: ${summaryData.avgRating})</li>
      </ul>
    </body></html>`;

    for (const to of summaryData.recipients) {
      try {
        await opts.emailProvider.send({ to, subject, html, text });
        emailsSent += 1;
      } catch {
        failed += 1;
      }
    }
  }

  return { venuesProcessed, emailsSent, failed };
}
