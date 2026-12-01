import { transitionBill, transitionPayment, uuidv7, type BillStatus, type PaymentStatus } from '@tableflow/shared';
import { type createPgPool, withSystemDb } from '@tableflow/db';
import type { PaymentProviderRegistry } from '@tableflow/payments';

type WorkerPool = ReturnType<typeof createPgPool>;

export async function reconcilePendingPaymentsWorker(
  pool: WorkerPool,
  providerRegistry: PaymentProviderRegistry,
  ageMinutes = 3,
  transferTimeoutMinutes = 15,
): Promise<{ checked: number; updated: number; expiredTransfers: number }> {
  const candidates = await withSystemDb(pool, async (client) => {
    const res = await client.query<{
      id: string;
      tenant_id: string;
      venue_id: string;
      bill_id: string;
      provider: string;
      provider_ref: string;
      amount_minor: string;
      session_id: string;
    }>(
      `SELECT p.id, p.tenant_id, p.venue_id, p.bill_id, p.provider, p.provider_ref, p.amount_minor, b.session_id
       FROM payments p
       JOIN bills b ON b.id = p.bill_id
       WHERE p.status IN ('pending', 'authorized')
         AND p.provider_ref IS NOT NULL
         AND p.created_at < NOW() - ($1 || ' minutes')::interval`,
      [ageMinutes],
    );
    return res.rows;
  });

  let updated = 0;
  for (const row of candidates) {
    if (row.provider !== 'mock' && row.provider !== 'stripe' && row.provider !== 'razorpay') {
      continue;
    }
    const provider = providerRegistry.get(row.provider);
    const remote = await provider.fetchStatus(row.provider_ref);
    if (remote.status === 'pending' || remote.status === 'authorized') {
      continue;
    }

    const applied = await withSystemDb(pool, async (client) => {
      const pRes = await client.query<{ status: PaymentStatus }>(
        `SELECT status FROM payments WHERE id = $1 FOR UPDATE`,
        [row.id],
      );
      const currentStatus = pRes.rows[0]?.status;
      if (currentStatus === undefined) {
        return false;
      }

      if (remote.status === 'captured') {
        const trans = transitionPayment(currentStatus, { type: 'CAPTURE' });
        if (!trans.ok) {
          return false;
        }
        await client.query(`UPDATE payments SET status = $2, captured_at = NOW() WHERE id = $1`, [
          row.id,
          trans.state,
        ]);

        const billRes = await client.query<{
          total_minor: string;
          status: BillStatus;
          version: number;
        }>(`SELECT total_minor, status, version FROM bills WHERE id = $1 FOR UPDATE`, [row.bill_id]);
        const bRow = billRes.rows[0];
        if (bRow !== undefined) {
          const sumRes = await client.query<{ paid_minor: string }>(
            `SELECT COALESCE(SUM(p.amount_minor) - COALESCE((
                SELECT SUM(r.amount_minor)
                FROM refunds r
                JOIN payments p2 ON p2.id = r.payment_id
                WHERE p2.bill_id = $1 AND r.status = 'succeeded'
              ), 0), 0) AS paid_minor
             FROM payments p
             WHERE p.bill_id = $1 AND p.status IN ('captured', 'partially_refunded')`,
            [row.bill_id],
          );
          const paidMinor = Math.max(0, Number(sumRes.rows[0]?.paid_minor ?? 0));
          const totalMinor = Number(bRow.total_minor);
          const balanceMinor = Math.max(0, totalMinor - paidMinor);
          const billTrans = transitionBill(bRow.status, {
            type: 'RECORD_PAYMENT',
            balanceMinor,
          });
          const nextBillStatus = billTrans.ok ? billTrans.state : balanceMinor === 0 ? 'paid' : 'partially_paid';
          const nextVersion = bRow.version + 1;
          await client.query(
            `UPDATE bills
             SET paid_minor = $2, balance_minor = $3, status = $4, version = $5, updated_at = NOW()
             WHERE id = $1`,
            [row.bill_id, paidMinor, balanceMinor, nextBillStatus, nextVersion],
          );
          await client.query(
            `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
               ($1, $2, $3, $4, 'payment.captured', $5::jsonb),
               ($6, $2, $3, $4, 'bill.updated', $7::jsonb)`,
            [
              uuidv7(),
              row.tenant_id,
              row.venue_id,
              `session:${row.session_id}`,
              JSON.stringify({ paymentId: row.id, billId: row.bill_id, amountMinor: Number(row.amount_minor) }),
              uuidv7(),
              JSON.stringify({ billId: row.bill_id, version: nextVersion, balanceMinor }),
            ],
          );
        }
        return true;
      }

      const failEvent = remote.status === 'expired' ? ({ type: 'EXPIRE' } as const) : ({ type: 'FAIL' } as const);
      const trans = transitionPayment(currentStatus, failEvent);
      if (!trans.ok) {
        return false;
      }
      await client.query(
        `UPDATE payments SET status = $2, failure_code = COALESCE(failure_code, $3) WHERE id = $1`,
        [row.id, trans.state, `reconcile_${remote.status}`],
      );
      await client.query(
        `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
         VALUES ($1, $2, $3, $4, 'payment.failed', $5::jsonb)`,
        [
          uuidv7(),
          row.tenant_id,
          row.venue_id,
          `session:${row.session_id}`,
          JSON.stringify({ paymentId: row.id, failureCode: `reconcile_${remote.status}` }),
        ],
      );
      return true;
    });

    if (applied) {
      updated += 1;
    }
  }

  const expiredTransfers = await withSystemDb(pool, async (client) => {
    const res = await client.query<{
      id: string;
      tenant_id: string;
      venue_id: string;
      session_id: string;
    }>(
      `SELECT p.id, p.tenant_id, p.venue_id, b.session_id
       FROM payments p
       JOIN bills b ON b.id = p.bill_id
       WHERE p.status = 'awaiting_transfer'
         AND p.created_at < NOW() - ($1 || ' minutes')::interval`,
      [transferTimeoutMinutes],
    );
    let expired = 0;
    for (const row of res.rows) {
      const upd = await client.query(
        `UPDATE payments
         SET status = 'expired', failure_code = COALESCE(failure_code, 'transfer_expired')
         WHERE id = $1 AND status = 'awaiting_transfer'`,
        [row.id],
      );
      if ((upd.rowCount ?? 0) > 0) {
        expired += 1;
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'payment.failed', $5::jsonb)`,
          [
            uuidv7(),
            row.tenant_id,
            row.venue_id,
            `session:${row.session_id}`,
            JSON.stringify({ paymentId: row.id, failureCode: 'transfer_expired' }),
          ],
        );
      }
    }
    return expired;
  });

  return { checked: candidates.length, updated, expiredTransfers };
}
