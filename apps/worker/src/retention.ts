import { type createPgPool, withSystemDb } from '@tableflow/db';

type WorkerPool = ReturnType<typeof createPgPool>;

export interface RetentionSweepOptions {
  readonly idleTimeoutHours?: number | undefined;
  readonly anonymizeInactiveMonths?: number | undefined;
  readonly now?: Date | undefined;
}

export interface RetentionSweepStats {
  readonly expiredSessions: number;
  readonly purgedIdempotencyKeys: number;
  readonly anonymizedProfiles: number;
  readonly scrubbedReceiptEmails: number;
}

/**
 * Worker retention & expiry sweep (§11 / §18 P2):
 * 1. Expires idle `open` sessions beyond idleTimeoutHours and releases tables.
 * 2. Purges expired idempotency keys.
 * 3. Anonymizes inactive guest PII after retention window (default 24 months)
 *    while preserving financial/receipt/loyalty ledgers.
 */
export async function runRetentionSweep(
  pool: WorkerPool,
  opts: RetentionSweepOptions = {},
): Promise<RetentionSweepStats> {
  const idleTimeoutHours = opts.idleTimeoutHours ?? 24;
  const anonymizeInactiveMonths = opts.anonymizeInactiveMonths ?? 24;
  const now = opts.now ?? new Date();
  const idleCutoff = new Date(now.getTime() - idleTimeoutHours * 3600_000);
  const piiCutoff = new Date(now);
  piiCutoff.setUTCMonth(piiCutoff.getUTCMonth() - anonymizeInactiveMonths);

  return withSystemDb(pool, async (client) => {
    const expiredSessRes = await client.query<{ id: string; table_id: string }>(
      `UPDATE table_sessions s
       SET status = 'expired', closed_at = COALESCE(closed_at, $2::timestamptz), updated_at = $2::timestamptz
       WHERE s.status = 'open'
         AND s.opened_at < $1::timestamptz
         AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.session_id = s.id)
       RETURNING s.id, s.table_id`,
      [idleCutoff.toISOString(), now.toISOString()],
    );

    if (expiredSessRes.rows.length > 0) {
      const tableIds = [...new Set(expiredSessRes.rows.map((r) => r.table_id))];
      await client.query(
        `UPDATE tables
         SET status = 'free', updated_at = $2::timestamptz
         WHERE id = ANY($1::uuid[]) AND status = 'occupied'`,
        [tableIds, now.toISOString()],
      );
    }

    const idemRes = await client.query(
      `DELETE FROM idempotency_keys WHERE expires_at < $1::timestamptz`,
      [now.toISOString()],
    );

    const profileRes = await client.query(
      `UPDATE guest_profiles
       SET email_enc = NULL,
           email_blind_index = NULL,
           phone_enc = NULL,
           phone_blind_index = NULL,
           marketing_consent = false,
           verified_at = NULL,
           updated_at = $2::timestamptz
       WHERE updated_at < $1::timestamptz
         AND (email_enc IS NOT NULL OR phone_enc IS NOT NULL OR email_blind_index IS NOT NULL OR phone_blind_index IS NOT NULL)`,
      [piiCutoff.toISOString(), now.toISOString()],
    );

    const receiptRes = await client.query(
      `UPDATE receipts
       SET email_enc = NULL
       WHERE created_at < $1::timestamptz AND email_enc IS NOT NULL`,
      [piiCutoff.toISOString()],
    );

    return {
      expiredSessions: expiredSessRes.rowCount ?? 0,
      purgedIdempotencyKeys: idemRes.rowCount ?? 0,
      anonymizedProfiles: profileRes.rowCount ?? 0,
      scrubbedReceiptEmails: receiptRes.rowCount ?? 0,
    };
  });
}
