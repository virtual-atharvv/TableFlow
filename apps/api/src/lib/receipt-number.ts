import type pg from 'pg';
import { uuidv7 } from '@tableflow/shared';

function resolveVenueYear(timezoneRaw: string | null | undefined, now: Date): number {
  const tz = typeof timezoneRaw === 'string' && timezoneRaw.trim().length > 0 ? timezoneRaw.trim() : 'UTC';
  try {
    const yearStr = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric' }).format(now);
    const parsed = Number.parseInt(yearStr, 10);
    if (Number.isInteger(parsed) && parsed >= 2000 && parsed <= 9999) {
      return parsed;
    }
  } catch {
    // Invalid timezone falls back to UTC year
  }
  return now.getUTCFullYear();
}

/**
 * Atomically allocates the next monotonic receipt number (`RCP-YYYY-000001`)
 * scoped per venue and calendar year in the venue's local timezone.
 */
export async function nextSequentialReceiptNumber(
  client: pg.PoolClient,
  tenantId: string,
  venueId: string,
  now = new Date(),
): Promise<string> {
  const tzRes = await client.query<{ timezone: string | null }>(
    `SELECT timezone FROM venues WHERE id = $1 LIMIT 1`,
    [venueId],
  );
  const year = resolveVenueYear(tzRes.rows[0]?.timezone, now);

  const seqRes = await client.query<{ last_seq: number }>(
    `INSERT INTO receipt_sequences (id, tenant_id, venue_id, year, last_seq)
     VALUES ($1, $2, $3, $4, 1)
     ON CONFLICT (venue_id, year)
     DO UPDATE SET last_seq = receipt_sequences.last_seq + 1
     RETURNING last_seq`,
    [uuidv7(), tenantId, venueId, year],
  );
  const seq = seqRes.rows[0]?.last_seq ?? 1;
  return `RCP-${year}-${String(seq).padStart(6, '0')}`;
}
