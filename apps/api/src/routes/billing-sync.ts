import type pg from 'pg';
import {
  AppError,
  assertNonNegativeMinorUnits,
  calculateBill,
  computeLineTaxBreakdown,
  ErrorCode,
  transitionBill,
  transitionPayment,
  transitionTableSession,
  uuidv7,
  type BillPaymentSummary,
  type BillStatus,
  type BillView,
  type PaymentMethodName,
  type PaymentStatus,
  type RoundingPolicy,
  type TableSessionStatus,
  type TableStatus,
} from '@tableflow/shared';
import { withSystemDb } from '@tableflow/db';
import type { PaymentProviderRegistry } from '@tableflow/payments';
import { nextSequentialReceiptNumber } from '../lib/receipt-number.js';

export function isActiveTableSession(status: TableSessionStatus): boolean {
  return status === 'open' || status === 'ordering' || status === 'paying';
}

function parseRoundingPolicy(raw: string): RoundingPolicy {
  if (raw === 'nearest_5' || raw === 'nearest_10' || raw === 'nearest_unit') {
    return raw;
  }
  return 'none';
}

export interface SessionBillContext {
  readonly sessionId: string;
  readonly tenantId: string;
  readonly venueId: string;
  readonly tableId: string;
  readonly sessionStatus: TableSessionStatus;
  readonly tableCode: string;
  readonly tableLabel: string;
  readonly tableStatus: TableStatus;
  readonly currency: string;
  readonly roundingPolicy: RoundingPolicy;
  readonly taxMode: 'inclusive' | 'exclusive';
  readonly serviceChargeBps: number;
  readonly tipPresetsBps: readonly number[];
  readonly tipDefaultBps: number;
  readonly paymentMethodsEnabled: readonly string[];
}

export interface SyncedBillResult {
  readonly context: SessionBillContext;
  readonly bill: BillView;
  readonly rawTotalWithoutTipMinor: number;
  readonly totalCapturedPrincipalMinor: number;
  readonly totalCapturedTipMinor: number;
  readonly totalRefundedMinor: number;
}

export interface LockedBillLineRow {
  readonly id: string;
  readonly order_item_id: string;
  readonly description: string;
  readonly qty: number;
  readonly amount_minor: string;
  readonly tax_minor: string;
  readonly claimed_by_participant_id: string | null;
  readonly claim_expires_at: Date | null;
}

export interface PaymentRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly venue_id: string;
  readonly bill_id: string;
  readonly participant_id: string | null;
  readonly method: PaymentMethodName;
  readonly provider: string;
  readonly provider_ref: string | null;
  readonly amount_minor: string;
  readonly tip_minor: string;
  readonly currency: string;
  readonly status: PaymentStatus;
  readonly failure_code: string | null;
  readonly created_at: Date;
  readonly captured_at: Date | null;
}

export async function syncAndLoadBill(
  client: pg.PoolClient,
  params: { readonly sessionId: string; readonly lock?: boolean | undefined },
): Promise<SyncedBillResult> {
  const lockSql = params.lock === true ? 'FOR UPDATE OF s' : '';
  const sessRes = await client.query<{
    session_id: string;
    tenant_id: string;
    venue_id: string;
    table_id: string;
    session_status: TableSessionStatus;
    table_code: string;
    table_label: string;
    table_status: TableStatus;
    currency: string;
    rounding: string;
    tax_mode: string;
    service_charge_bps: number;
    tip_presets_bps: number[];
    tip_default_bps: number;
    payment_methods_enabled: string[];
  }>(
    `SELECT s.id AS session_id, s.tenant_id, s.venue_id, s.table_id, s.status AS session_status,
            t.code AS table_code, t.label AS table_label, t.status AS table_status,
            v.currency, vs.rounding, vs.tax_mode, vs.service_charge_bps,
            vs.tip_presets_bps, vs.tip_default_bps, vs.payment_methods_enabled
     FROM table_sessions s
     JOIN tables t ON t.id = s.table_id
     JOIN venues v ON v.id = s.venue_id
     JOIN venue_settings vs ON vs.venue_id = s.venue_id
     WHERE s.id = $1
     ${lockSql}`,
    [params.sessionId],
  );

  const sRow = sessRes.rows[0];
  if (sRow === undefined) {
    throw new AppError({
      code: ErrorCode.RESOURCE_NOT_FOUND,
      httpStatus: 404,
      message: 'Session not found',
    });
  }

  const context: SessionBillContext = {
    sessionId: sRow.session_id,
    tenantId: sRow.tenant_id,
    venueId: sRow.venue_id,
    tableId: sRow.table_id,
    sessionStatus: sRow.session_status,
    tableCode: sRow.table_code,
    tableLabel: sRow.table_label,
    tableStatus: sRow.table_status,
    currency: sRow.currency,
    roundingPolicy: parseRoundingPolicy(sRow.rounding),
    taxMode: sRow.tax_mode === 'inclusive' ? 'inclusive' : 'exclusive',
    serviceChargeBps: sRow.service_charge_bps,
    tipPresetsBps: sRow.tip_presets_bps,
    tipDefaultBps: sRow.tip_default_bps,
    paymentMethodsEnabled: sRow.payment_methods_enabled,
  };

  let billRes = await client.query<{
    id: string;
    version: number;
    subtotal_minor: string;
    discount_minor: string;
    service_charge_minor: string;
    tax_minor: string;
    tip_minor: string;
    rounding_minor: string;
    total_minor: string;
    paid_minor: string;
    balance_minor: string;
    status: BillStatus;
  }>(`SELECT * FROM bills WHERE session_id = $1 FOR UPDATE`, [context.sessionId]);

  if (billRes.rows[0] === undefined) {
    await client.query(
      `INSERT INTO bills (id, tenant_id, venue_id, session_id, currency, status)
       VALUES ($1, $2, $3, $4, $5, 'open')
       ON CONFLICT (session_id) DO NOTHING`,
      [uuidv7(), context.tenantId, context.venueId, context.sessionId, context.currency],
    );
    billRes = await client.query<{
      id: string;
      version: number;
      subtotal_minor: string;
      discount_minor: string;
      service_charge_minor: string;
      tax_minor: string;
      tip_minor: string;
      rounding_minor: string;
      total_minor: string;
      paid_minor: string;
      balance_minor: string;
      status: BillStatus;
    }>(`SELECT * FROM bills WHERE session_id = $1 FOR UPDATE`, [context.sessionId]);
  }

  const billRow = billRes.rows[0];
  if (billRow === undefined) {
    throw new AppError({
      code: ErrorCode.INTERNAL_ERROR,
      httpStatus: 500,
      message: 'Failed to initialize bill record',
    });
  }

  // Expire elapsed line claims before reading
  await client.query(
    `UPDATE bill_lines
     SET claimed_by_participant_id = NULL, claim_expires_at = NULL
     WHERE bill_id = $1 AND claim_expires_at IS NOT NULL AND claim_expires_at < NOW()`,
    [billRow.id],
  );

  const itemsRes = await client.query<{
    order_item_id: string;
    name_snapshot: string;
    variant_name: string | null;
    qty: number;
    line_total_minor: string;
    tax_rate_bps: number;
    tax_inclusive: boolean;
  }>(
    `SELECT oi.id AS order_item_id, oi.name_snapshot, oi.variant_name, oi.qty,
            oi.line_total_minor, oi.tax_rate_bps, oi.tax_inclusive
     FROM order_items oi
     JOIN orders o ON o.id = oi.order_id
     WHERE o.session_id = $1
       AND o.status IN ('confirmed', 'in_progress', 'ready', 'completed')
       AND oi.status != 'voided'
     ORDER BY oi.created_at ASC, oi.id ASC`,
    [context.sessionId],
  );

  const existingLinesRes = await client.query<LockedBillLineRow>(
    `SELECT id, order_item_id, description, qty, amount_minor, tax_minor, claimed_by_participant_id, claim_expires_at
     FROM bill_lines
     WHERE bill_id = $1
     ORDER BY id ASC
     FOR UPDATE`,
    [billRow.id],
  );

  const existingByOrderItem = new Map(existingLinesRes.rows.map((l) => [l.order_item_id, l]));
  const activeOrderItemIds = itemsRes.rows.map((i) => i.order_item_id);
  let linesChanged = false;

  if (activeOrderItemIds.length === 0) {
    if (existingLinesRes.rows.length > 0) {
      await client.query(`DELETE FROM bill_lines WHERE bill_id = $1`, [billRow.id]);
      linesChanged = true;
    }
  } else {
    const delRes = await client.query(
      `DELETE FROM bill_lines WHERE bill_id = $1 AND NOT (order_item_id = ANY($2::uuid[]))`,
      [billRow.id, activeOrderItemIds],
    );
    if ((delRes.rowCount ?? 0) > 0) {
      linesChanged = true;
    }
  }

  for (const item of itemsRes.rows) {
    const lineTotal = assertNonNegativeMinorUnits(Number(item.line_total_minor), 'lineTotalMinor');
    const breakdown = computeLineTaxBreakdown(lineTotal, item.tax_rate_bps, item.tax_inclusive);
    const description =
      item.variant_name !== null && item.variant_name.length > 0
        ? `${item.name_snapshot} (${item.variant_name})`
        : item.name_snapshot;
    const prev = existingByOrderItem.get(item.order_item_id);
    if (prev === undefined) {
      await client.query(
        `INSERT INTO bill_lines (id, tenant_id, bill_id, order_item_id, description, qty, amount_minor, tax_minor)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          uuidv7(),
          context.tenantId,
          billRow.id,
          item.order_item_id,
          description,
          item.qty,
          lineTotal,
          breakdown.taxMinor,
        ],
      );
      linesChanged = true;
    } else if (
      Number(prev.amount_minor) !== lineTotal ||
      Number(prev.tax_minor) !== breakdown.taxMinor ||
      prev.qty !== item.qty ||
      prev.description !== description
    ) {
      await client.query(
        `UPDATE bill_lines
         SET description = $2, qty = $3, amount_minor = $4, tax_minor = $5
         WHERE id = $1`,
        [prev.id, description, item.qty, lineTotal, breakdown.taxMinor],
      );
      linesChanged = true;
    }
  }

  const finalLinesRes = await client.query<LockedBillLineRow>(
    `SELECT id, order_item_id, description, qty, amount_minor, tax_minor, claimed_by_participant_id, claim_expires_at
     FROM bill_lines
     WHERE bill_id = $1
     ORDER BY id ASC`,
    [billRow.id],
  );

  const allocRes = await client.query<{ bill_line_id: string }>(
    `SELECT pa.bill_line_id
     FROM payment_allocations pa
     JOIN payments p ON p.id = pa.payment_id
     WHERE p.bill_id = $1
       AND p.status IN ('initiated', 'pending', 'authorized', 'awaiting_cash', 'awaiting_transfer', 'captured', 'partially_refunded')`,
    [billRow.id],
  );
  const lockedLineIds = new Set(allocRes.rows.map((r) => r.bill_line_id));

  const itemMetaByOrderItemId = new Map(itemsRes.rows.map((r) => [r.order_item_id, r]));

  const adjustmentsRes = await client.query<{
    id: string;
    kind: string;
    amount_minor: string;
    reason: string;
    created_at: Date;
  }>(
    `SELECT id, kind, amount_minor, reason, created_at
     FROM bill_adjustments
     WHERE bill_id = $1
     ORDER BY created_at ASC, id ASC`,
    [billRow.id],
  );

  const paymentsRes = await client.query<PaymentRow>(
    `SELECT id, tenant_id, venue_id, bill_id, participant_id, method, provider, provider_ref,
            amount_minor, tip_minor, currency, status, failure_code, created_at, captured_at
     FROM payments
     WHERE bill_id = $1
     ORDER BY created_at ASC, id ASC`,
    [billRow.id],
  );

  const refundSumsRes = await client.query<{ payment_id: string; total_refunded: string }>(
    `SELECT r.payment_id, COALESCE(SUM(r.amount_minor), 0)::bigint AS total_refunded
     FROM refunds r
     JOIN payments p ON p.id = r.payment_id
     WHERE p.bill_id = $1 AND r.status = 'succeeded'
     GROUP BY r.payment_id`,
    [billRow.id],
  );
  const refundMap = new Map(
    refundSumsRes.rows.map((r) => [r.payment_id, Number(r.total_refunded)]),
  );

  let totalCapturedPrincipalMinor = 0;
  let totalCapturedTipMinor = 0;
  let totalRefundedMinor = 0;

  const paymentSummaries: BillPaymentSummary[] = paymentsRes.rows.map((p) => {
    const pAmount = Number(p.amount_minor);
    const pTip = Number(p.tip_minor);
    const pRefunded = refundMap.get(p.id) ?? 0;

    if (p.status === 'captured' || p.status === 'partially_refunded' || p.status === 'refunded') {
      const tipRefunded = Math.min(pTip, Math.max(0, pRefunded - pAmount));
      const principalRefunded = Math.min(pAmount, pRefunded);
      totalCapturedPrincipalMinor += Math.max(0, pAmount - principalRefunded);
      totalCapturedTipMinor += Math.max(0, pTip - tipRefunded);
      totalRefundedMinor += pRefunded;
    }

    return {
      id: p.id,
      participantId: p.participant_id,
      method: p.method,
      provider: p.provider,
      amountMinor: pAmount,
      tipMinor: pTip,
      refundedMinor: pRefunded,
      status: p.status,
      createdAt: p.created_at.toISOString(),
      capturedAt: p.captured_at?.toISOString() ?? null,
    };
  });

  const netPaidMinor = totalCapturedPrincipalMinor + totalCapturedTipMinor;

  const preTipCalc = calculateBill({
    currency: context.currency,
    roundingPolicy: context.roundingPolicy,
    serviceChargeBps: context.serviceChargeBps,
    items: finalLinesRes.rows.map((line) => {
      const meta = itemMetaByOrderItemId.get(line.order_item_id);
      return {
        id: line.id,
        lineTotalMinor: Number(line.amount_minor),
        taxRateBps: meta?.tax_rate_bps ?? 0,
        taxInclusive: meta?.tax_inclusive ?? false,
        claimedByParticipantId: line.claimed_by_participant_id,
      };
    }),
    adjustments: adjustmentsRes.rows.map((a) => ({ amountMinor: Number(a.amount_minor) })),
    tipMinor: 0,
    paidMinor: 0,
  });

  const calc = calculateBill({
    currency: context.currency,
    roundingPolicy: context.roundingPolicy,
    serviceChargeBps: context.serviceChargeBps,
    items: finalLinesRes.rows.map((line) => {
      const meta = itemMetaByOrderItemId.get(line.order_item_id);
      return {
        id: line.id,
        lineTotalMinor: Number(line.amount_minor),
        taxRateBps: meta?.tax_rate_bps ?? 0,
        taxInclusive: meta?.tax_inclusive ?? false,
        claimedByParticipantId: line.claimed_by_participant_id,
      };
    }),
    adjustments: adjustmentsRes.rows.map((a) => ({ amountMinor: Number(a.amount_minor) })),
    tipMinor: totalCapturedTipMinor,
    paidMinor: netPaidMinor,
  });

  let nextStatus: BillStatus = billRow.status;
  if (billRow.status !== 'void') {
    if (calc.paidMinor > 0) {
      const t = transitionBill(billRow.status, {
        type: 'RECORD_PAYMENT',
        balanceMinor: calc.balanceMinor,
      });
      nextStatus = t.ok ? t.state : calc.balanceMinor === 0 ? 'paid' : 'partially_paid';
    } else if (adjustmentsRes.rows.length > 0 && calc.balanceMinor === 0) {
      nextStatus = 'paid';
    } else {
      nextStatus = 'open';
    }
  }

  const amountsChanged =
    linesChanged ||
    Number(billRow.subtotal_minor) !== calc.subtotalMinor ||
    Number(billRow.discount_minor) !== calc.discountMinor ||
    Number(billRow.service_charge_minor) !== calc.serviceChargeMinor ||
    Number(billRow.tax_minor) !== calc.taxMinor ||
    Number(billRow.tip_minor) !== calc.tipMinor ||
    Number(billRow.rounding_minor) !== calc.roundingMinor ||
    Number(billRow.total_minor) !== calc.totalMinor ||
    Number(billRow.paid_minor) !== calc.paidMinor ||
    Number(billRow.balance_minor) !== calc.balanceMinor ||
    billRow.status !== nextStatus;

  let currentVersion = billRow.version;
  if (amountsChanged) {
    currentVersion = billRow.version + 1;
    await client.query(
      `UPDATE bills
       SET version = $2,
           subtotal_minor = $3,
           discount_minor = $4,
           service_charge_minor = $5,
           tax_minor = $6,
           tip_minor = $7,
           rounding_minor = $8,
           total_minor = $9,
           paid_minor = $10,
           balance_minor = $11,
           status = $12,
           updated_at = NOW()
       WHERE id = $1`,
      [
        billRow.id,
        currentVersion,
        calc.subtotalMinor,
        calc.discountMinor,
        calc.serviceChargeMinor,
        calc.taxMinor,
        calc.tipMinor,
        calc.roundingMinor,
        calc.totalMinor,
        calc.paidMinor,
        calc.balanceMinor,
        nextStatus,
      ],
    );

    if (linesChanged) {
      await client.query(
        `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
         VALUES ($1, $2, $3, $4, 'bill.updated', $5::jsonb)`,
        [
          uuidv7(),
          context.tenantId,
          context.venueId,
          `session:${context.sessionId}`,
          JSON.stringify({
            billId: billRow.id,
            version: currentVersion,
            balanceMinor: calc.balanceMinor,
          }),
        ],
      );
    }
  }

  const billView: BillView = {
    id: billRow.id,
    venueId: context.venueId,
    sessionId: context.sessionId,
    tableCode: context.tableCode,
    tableLabel: context.tableLabel,
    version: currentVersion,
    currency: context.currency,
    roundingPolicy: context.roundingPolicy,
    taxMode: context.taxMode,
    serviceChargeBps: context.serviceChargeBps,
    tipPresetsBps: [...context.tipPresetsBps],
    tipDefaultBps: context.tipDefaultBps,
    paymentMethodsEnabled: [...context.paymentMethodsEnabled],
    subtotalMinor: calc.subtotalMinor,
    discountMinor: calc.discountMinor,
    serviceChargeMinor: calc.serviceChargeMinor,
    taxMinor: calc.taxMinor,
    tipMinor: calc.tipMinor,
    roundingMinor: calc.roundingMinor,
    totalMinor: calc.totalMinor,
    paidMinor: calc.paidMinor,
    balanceMinor: calc.balanceMinor,
    status: nextStatus,
    lines: finalLinesRes.rows.map((l) => {
      const meta = itemMetaByOrderItemId.get(l.order_item_id);
      return {
        id: l.id,
        orderItemId: l.order_item_id,
        description: l.description,
        qty: l.qty,
        amountMinor: Number(l.amount_minor),
        taxMinor: Number(l.tax_minor),
        taxRateBps: meta?.tax_rate_bps ?? 0,
        taxInclusive: meta?.tax_inclusive ?? false,
        claimedByParticipantId: l.claimed_by_participant_id,
        claimExpiresAt: l.claim_expires_at?.toISOString() ?? null,
        isPaid: lockedLineIds.has(l.id),
      };
    }),
    adjustments: adjustmentsRes.rows.map((a) => ({
      id: a.id,
      kind: a.kind,
      amountMinor: Number(a.amount_minor),
      reason: a.reason,
      createdAt: a.created_at.toISOString(),
    })),
    payments: paymentSummaries,
  };

  return {
    context,
    bill: billView,
    rawTotalWithoutTipMinor: preTipCalc.totalMinor,
    totalCapturedPrincipalMinor,
    totalCapturedTipMinor,
    totalRefundedMinor,
  };
}

export async function applyCapturedPaymentEffects(
  client: pg.PoolClient,
  payment: {
    readonly id: string;
    readonly tenantId: string;
    readonly venueId: string;
    readonly billId: string;
    readonly sessionId: string;
    readonly amountMinor: number;
  },
): Promise<SyncedBillResult> {
  const synced = await syncAndLoadBill(client, { sessionId: payment.sessionId, lock: true });
  const billPayload = JSON.stringify({
    billId: synced.bill.id,
    version: synced.bill.version,
    balanceMinor: synced.bill.balanceMinor,
  });
  const capturedPayload = JSON.stringify({
    paymentId: payment.id,
    billId: synced.bill.id,
    amountMinor: payment.amountMinor,
  });

  await client.query(
    `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
       ($1, $2, $3, $4, 'payment.captured', $5::jsonb),
       ($6, $2, $3, $7, 'payment.captured', $5::jsonb),
       ($8, $2, $3, $4, 'bill.updated', $9::jsonb)`,
    [
      uuidv7(),
      payment.tenantId,
      payment.venueId,
      `session:${payment.sessionId}`,
      capturedPayload,
      uuidv7(),
      `venue:${payment.venueId}:floor`,
      uuidv7(),
      billPayload,
    ],
  );

  if (synced.bill.balanceMinor === 0 && isActiveTableSession(synced.context.sessionStatus)) {
    const preSettleStatus: TableSessionStatus =
      synced.context.sessionStatus === 'open' || synced.context.sessionStatus === 'ordering'
        ? 'paying'
        : synced.context.sessionStatus;
    const closeSess = transitionTableSession(preSettleStatus, {
      type: 'SETTLE_BALANCE',
      balanceMinor: synced.bill.balanceMinor,
    });
    if (closeSess.ok) {
      await client.query(
        `UPDATE table_sessions SET status = $2, closed_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [synced.context.sessionId, closeSess.state],
      );
      if (
        synced.context.tableStatus !== 'dirty' &&
        synced.context.tableStatus !== 'blocked' &&
        synced.context.tableStatus !== 'free'
      ) {
        await client.query(`UPDATE tables SET status = 'dirty', updated_at = NOW() WHERE id = $1`, [
          synced.context.tableId,
        ]);
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'table.status_changed', $5::jsonb)`,
          [
            uuidv7(),
            payment.tenantId,
            payment.venueId,
            `venue:${payment.venueId}:floor`,
            JSON.stringify({
              tableId: synced.context.tableId,
              from: synced.context.tableStatus,
              to: 'dirty',
            }),
          ],
        );
      }
      const closePayload = JSON.stringify({
        sessionId: synced.context.sessionId,
        tableId: synced.context.tableId,
        reason: 'bill_paid',
      });
      await client.query(
        `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
           ($1, $2, $3, $4, 'session.closed', $5::jsonb),
           ($6, $2, $3, $7, 'session.closed', $5::jsonb)`,
        [
          uuidv7(),
          payment.tenantId,
          payment.venueId,
          `session:${synced.context.sessionId}`,
          closePayload,
          uuidv7(),
          `venue:${payment.venueId}:floor`,
        ],
      );
    }

    const existingReceipt = await client.query<{ id: string }>(
      `SELECT id FROM receipts WHERE session_id = $1 LIMIT 1`,
      [synced.context.sessionId],
    );
    if (existingReceipt.rows[0] === undefined) {
      const receiptNumber = await nextSequentialReceiptNumber(
        client,
        payment.tenantId,
        payment.venueId,
      );
      await client.query(
        `INSERT INTO receipts (id, tenant_id, venue_id, session_id, payment_id, receipt_number, locale, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'en', 'queued')`,
        [uuidv7(), payment.tenantId, payment.venueId, synced.context.sessionId, payment.id, receiptNumber],
      );
    }
  }

  return synced;
}

export async function reconcileStalePendingPayments(
  pool: pg.Pool,
  providerRegistry: PaymentProviderRegistry,
  ageMinutes = 3,
): Promise<{ checked: number; updated: number }> {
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
        await applyCapturedPaymentEffects(client, {
          id: row.id,
          tenantId: row.tenant_id,
          venueId: row.venue_id,
          billId: row.bill_id,
          sessionId: row.session_id,
          amountMinor: Number(row.amount_minor),
        });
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
      await syncAndLoadBill(client, { sessionId: row.session_id, lock: true });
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

  return { checked: candidates.length, updated };
}
