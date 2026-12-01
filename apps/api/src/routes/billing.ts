import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  allocateLargestRemainder,
  AppError,
  assertPermission,
  BankTransferInstructionsSchema,
  BillClaimRequestSchema,
  BillViewSchema,
  calculateBillSplitAmount,
  CashierAdjustmentCreateSchema,
  CashierCaptureCashSchema,
  CashierReconciliationSchema,
  CashierReconciliationSubmitSchema,
  CashierReconciliationRecordSchema,
  CashierRefundCreateSchema,
  CashierVoidBillSchema,
  computeRoundUpTipMinor,
  ErrorCode,
  formatMinorCurrency,
  GuestPaymentIntentCreateSchema,
  Permission,
  transitionBill,
  transitionPayment,
  UuidSchema,
  uuidv7,
  type ApiEnv,
  type BankTransferInstructions,
  type BillView,
  type PaymentMethodName,
  type PaymentStatus,
} from '@tableflow/shared';
import { withSystemDb, withTenantDb } from '@tableflow/db';
import type { PaymentProviderName, PaymentProviderRegistry } from '@tableflow/payments';
import type { RateLimiter } from '../lib/rate-limit.js';
import { requireGuest, requireStaff } from '../plugins/auth.js';
import { applyCapturedPaymentEffects, isActiveTableSession, syncAndLoadBill } from './billing-sync.js';

export interface BillingRoutesDeps {
  readonly pool: pg.Pool;
  readonly env: ApiEnv;
  readonly paymentRegistry: PaymentProviderRegistry;
  readonly rateLimiter: RateLimiter;
}

const GuestPaymentResponseSchema = z.object({
  payment: z.object({
    id: UuidSchema,
    billId: UuidSchema,
    method: z.string(),
    provider: z.string(),
    providerRef: z.string().nullable(),
    amountMinor: z.number().int().nonnegative(),
    tipMinor: z.number().int().nonnegative(),
    status: z.string(),
    clientSecret: z.string().nullable(),
    transferInstructions: BankTransferInstructionsSchema.optional(),
  }),
  bill: BillViewSchema,
});

const BillListSummarySchema = z.object({
  id: UuidSchema,
  venueId: UuidSchema,
  sessionId: UuidSchema,
  tableCode: z.string(),
  tableLabel: z.string(),
  currency: z.string(),
  totalMinor: z.number().int().nonnegative(),
  paidMinor: z.number().int().nonnegative(),
  balanceMinor: z.number().int().nonnegative(),
  status: z.string(),
  openCashPendingCount: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime({ offset: true }),
});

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

async function computeCashierReconciliationSummary(
  client: pg.PoolClient,
  venueId: string,
  hours: number,
) {
  const now = new Date();
  const from = new Date(now.getTime() - hours * 3600_000);

  const agg = await client.query<{
    method: PaymentMethodName;
    captured_count: number;
    captured_minor: string;
    tip_minor: string;
    refunded_minor: string;
  }>(
    `SELECT p.method,
            COUNT(*) FILTER (WHERE p.status IN ('captured', 'partially_refunded', 'refunded'))::int AS captured_count,
            COALESCE(SUM(p.amount_minor) FILTER (WHERE p.status IN ('captured', 'partially_refunded', 'refunded')), 0)::bigint AS captured_minor,
            COALESCE(SUM(p.tip_minor) FILTER (WHERE p.status IN ('captured', 'partially_refunded', 'refunded')), 0)::bigint AS tip_minor,
            COALESCE(SUM((SELECT COALESCE(SUM(r.amount_minor), 0) FROM refunds r WHERE r.payment_id = p.id AND r.status = 'succeeded')), 0)::bigint AS refunded_minor
     FROM payments p
     WHERE p.venue_id = $1 AND p.created_at >= $2
     GROUP BY p.method
     ORDER BY p.method ASC`,
    [venueId, from],
  );

  const [cashPendingRes, latestRes] = await Promise.all([
    client.query<{ open_cash_pending: string }>(
      `SELECT COALESCE(SUM(amount_minor + tip_minor), 0)::bigint AS open_cash_pending
       FROM payments
       WHERE venue_id = $1 AND status IN ('awaiting_cash', 'awaiting_transfer')`,
      [venueId],
    ),
    client.query<{
      id: string;
      venue_id: string;
      submitted_by_user_id: string;
      from_at: Date;
      to_at: Date;
      expected_cash_minor: string;
      counted_cash_minor: string;
      variance_minor: string;
      notes: string | null;
      created_at: Date;
    }>(
      `SELECT id, venue_id, submitted_by_user_id, from_at, to_at,
              expected_cash_minor::text, counted_cash_minor::text, variance_minor::text,
              notes, created_at
       FROM cash_reconciliations
       WHERE venue_id = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [venueId],
    ),
  ]);

  const totalsByMethod = agg.rows.map((r) => ({
    method: r.method,
    capturedCount: r.captured_count,
    capturedMinor: Number(r.captured_minor),
    tipMinor: Number(r.tip_minor),
    refundedMinor: Number(r.refunded_minor),
  }));

  const cashRow = totalsByMethod.find((m) => m.method === 'cash');
  const expectedCashMinor =
    cashRow !== undefined
      ? Math.max(0, cashRow.capturedMinor + cashRow.tipMinor - cashRow.refundedMinor)
      : 0;

  const latestRow = latestRes.rows[0];
  return {
    venueId,
    from: from.toISOString(),
    to: now.toISOString(),
    totalsByMethod,
    expectedCashMinor,
    openCashPendingMinor: Number(cashPendingRes.rows[0]?.open_cash_pending ?? '0'),
    totalCapturedMinor: totalsByMethod.reduce((s, r) => s + r.capturedMinor, 0),
    totalTipMinor: totalsByMethod.reduce((s, r) => s + r.tipMinor, 0),
    totalRefundedMinor: totalsByMethod.reduce((s, r) => s + r.refundedMinor, 0),
    latestReconciliation:
      latestRow !== undefined
        ? {
            id: latestRow.id,
            venueId: latestRow.venue_id,
            submittedByUserId: latestRow.submitted_by_user_id,
            fromAt: latestRow.from_at.toISOString(),
            toAt: latestRow.to_at.toISOString(),
            expectedCashMinor: Number(latestRow.expected_cash_minor),
            countedCashMinor: Number(latestRow.counted_cash_minor),
            varianceMinor: Number(latestRow.variance_minor),
            notes: latestRow.notes,
            createdAt: latestRow.created_at.toISOString(),
          }
        : null,
  };
}

export function registerBillingRoutes(app: FastifyInstance, deps: BillingRoutesDeps): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // -------------------------------------------------------------------------
  // Guest Billing & Split Claims
  // -------------------------------------------------------------------------

  typed.get(
    '/v1/guest/bill',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-billing'],
        summary: 'Load and synchronize current session bill, claims, and payment statuses',
        response: { 200: BillViewSchema },
      },
    },
    async (request) => {
      const guest = requireGuest(request);
      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const synced = await syncAndLoadBill(client, { sessionId: guest.sessionId, lock: false });
        return synced.bill;
      });
    },
  );

  typed.post(
    '/v1/guest/bill/claim',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-billing'],
        summary: 'Claim or release a bill line for split-by-item (120s TTL lock)',
        body: BillClaimRequestSchema,
        response: { 200: BillViewSchema },
      },
    },
    async (request) => {
      const guest = requireGuest(request);
      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const synced = await syncAndLoadBill(client, { sessionId: guest.sessionId, lock: true });
        if (!isActiveTableSession(synced.context.sessionStatus)) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'Session is no longer active',
          });
        }

        const lineRes = await client.query<{
          id: string;
          claimed_by_participant_id: string | null;
          claim_expires_at: Date | null;
        }>(
          `SELECT id, claimed_by_participant_id, claim_expires_at
           FROM bill_lines
           WHERE id = $1 AND bill_id = $2
           FOR UPDATE`,
          [request.body.billLineId, synced.bill.id],
        );
        const line = lineRes.rows[0];
        if (line === undefined) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Bill line not found',
          });
        }

        const lockRes = await client.query<{ id: string }>(
          `SELECT pa.id
           FROM payment_allocations pa
           JOIN payments p ON p.id = pa.payment_id
           WHERE pa.bill_line_id = $1
             AND p.status IN ('initiated', 'pending', 'authorized', 'awaiting_cash', 'awaiting_transfer', 'captured', 'partially_refunded')
           LIMIT 1`,
          [line.id],
        );
        if (lockRes.rows[0] !== undefined) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'Item is locked by an active or completed payment',
          });
        }

        const claimedByOther =
          line.claimed_by_participant_id !== null &&
          line.claimed_by_participant_id !== guest.participantId &&
          line.claim_expires_at !== null &&
          line.claim_expires_at.getTime() > Date.now();

        if (request.body.action === 'claim') {
          if (claimedByOther) {
            throw new AppError({
              code: ErrorCode.CONFLICT_STATE_TRANSITION,
              httpStatus: 409,
              message: 'This item is currently claimed by another diner at the table',
            });
          }
          await client.query(
            `UPDATE bill_lines
             SET claimed_by_participant_id = $2,
                 claim_expires_at = NOW() + INTERVAL '300 seconds'
             WHERE id = $1`,
            [line.id, guest.participantId],
          );
        } else {
          if (claimedByOther) {
            throw new AppError({
              code: ErrorCode.CONFLICT_STATE_TRANSITION,
              httpStatus: 409,
              message: 'Cannot release another diner claim',
            });
          }
          await client.query(
            `UPDATE bill_lines
             SET claimed_by_participant_id = NULL, claim_expires_at = NULL
             WHERE id = $1`,
            [line.id],
          );
        }

        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'bill.claim.changed', $5::jsonb)`,
          [
            uuidv7(),
            guest.tenantId,
            guest.venueId,
            `session:${guest.sessionId}`,
            JSON.stringify({ billId: synced.bill.id, billLineId: line.id }),
          ],
        );

        const refreshed = await syncAndLoadBill(client, { sessionId: guest.sessionId, lock: false });
        return refreshed.bill;
      });
    },
  );

  typed.post(
    '/v1/guest/bill/payments/intent',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-billing'],
        summary: 'Create server-authoritative split payment intent (idempotent via Idempotency-Key)',
        body: GuestPaymentIntentCreateSchema,
        response: { 201: GuestPaymentResponseSchema },
      },
    },
    async (request, reply) => {
      const guest = requireGuest(request);

      const limit = await deps.rateLimiter.consume(`payment_intent:${guest.sessionId}`, {
        limit: 10,
        windowSeconds: 60,
      });
      if (!limit.allowed) {
        reply.header('Retry-After', String(limit.retryAfterSeconds));
        throw new AppError({
          code: ErrorCode.RATE_LIMIT_EXCEEDED,
          httpStatus: 429,
          message: 'Too many payment attempts; please try again shortly',
          details: { retryAfterSeconds: limit.retryAfterSeconds },
        });
      }

      const body = request.body;
      const paymentId = uuidv7();
      const idemHeader = request.headers['idempotency-key'];
      const idempotencyKey = typeof idemHeader === 'string' && idemHeader.length > 0 ? idemHeader : paymentId;

      const prepared = await withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const synced = await syncAndLoadBill(client, { sessionId: guest.sessionId, lock: true });
        if (!isActiveTableSession(synced.context.sessionStatus)) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'Session is already closed',
          });
        }
        if (synced.bill.status === 'void') {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'Bill has been voided',
          });
        }
        if (body.billVersion !== undefined && body.billVersion !== synced.bill.version) {
          throw new AppError({
            code: ErrorCode.CONFLICT_VERSION_MISMATCH,
            httpStatus: 409,
            message: 'Bill updated since you loaded it; please review the latest total',
            details: { currentVersion: synced.bill.version, bill: synced.bill },
          });
        }
        if (!synced.context.paymentMethodsEnabled.includes(body.method)) {
          throw new AppError({
            code: ErrorCode.VALIDATION_ERROR,
            httpStatus: 400,
            message: `Payment method "${body.method}" is not enabled for this venue`,
          });
        }

        const calcResult = {
          subtotalMinor: synced.bill.subtotalMinor,
          discountMinor: synced.bill.discountMinor,
          serviceChargeMinor: synced.bill.serviceChargeMinor,
          taxMinor: synced.bill.taxMinor,
          tipMinor: synced.bill.tipMinor,
          roundingMinor: synced.bill.roundingMinor,
          totalMinor: synced.bill.totalMinor,
          paidMinor: synced.bill.paidMinor,
          balanceMinor: synced.bill.balanceMinor,
          lines: synced.bill.lines.map((l) => {
            const lineTotalGross = l.taxInclusive ? l.amountMinor : l.amountMinor + l.taxMinor;
            return {
              id: l.id,
              netMinor: l.amountMinor - (l.taxInclusive ? l.taxMinor : 0),
              discountMinor: 0,
              taxMinor: l.taxMinor,
              grossMinor: lineTotalGross,
              claimedByParticipantId: l.claimedByParticipantId,
            };
          }),
        };

        let allocatedLineIds: string[] = [];
        if (body.mode === 'by_item') {
          const lineIds = body.lineIds ?? [];
          if (lineIds.length === 0) {
            throw new AppError({
              code: ErrorCode.VALIDATION_ERROR,
              httpStatus: 400,
              message: 'Select at least one item for split by item',
            });
          }
          const lockedLinesRes = await client.query<{ bill_line_id: string }>(
            `SELECT pa.bill_line_id
             FROM payment_allocations pa
             JOIN payments p ON p.id = pa.payment_id
             WHERE pa.bill_line_id = ANY($1::uuid[])
               AND p.status IN ('initiated', 'pending', 'authorized', 'awaiting_cash', 'awaiting_transfer', 'captured', 'partially_refunded')`,
            [lineIds],
          );
          if (lockedLinesRes.rows.length > 0) {
            throw new AppError({
              code: ErrorCode.CONFLICT_STATE_TRANSITION,
              httpStatus: 409,
              message: 'One or more selected items are already locked by a pending or paid payment',
            });
          }
          for (const lid of lineIds) {
            const targetLine = synced.bill.lines.find((l) => l.id === lid);
            if (targetLine === undefined) {
              throw new AppError({
                code: ErrorCode.RESOURCE_NOT_FOUND,
                httpStatus: 404,
                message: 'Selected bill line does not belong to this bill',
              });
            }
            if (
              targetLine.claimedByParticipantId !== null &&
              targetLine.claimedByParticipantId !== guest.participantId &&
              targetLine.claimExpiresAt !== null &&
              new Date(targetLine.claimExpiresAt).getTime() > Date.now()
            ) {
              throw new AppError({
                code: ErrorCode.CONFLICT_STATE_TRANSITION,
                httpStatus: 409,
                message: 'Selected item is claimed by another diner',
              });
            }
          }
          allocatedLineIds = lineIds;
        } else if (body.mode === 'pay_for_others') {
          const targets = body.targetParticipantIds ?? [];
          const claimedIds = synced.bill.lines
            .filter(
              (l) =>
                l.claimedByParticipantId !== null && targets.includes(l.claimedByParticipantId),
            )
            .map((l) => l.id);
          if (claimedIds.length === 0) {
            throw new AppError({
              code: ErrorCode.VALIDATION_ERROR,
              httpStatus: 400,
              message: 'Selected guests have no claimed items',
            });
          }
          const lockedLinesRes = await client.query<{ bill_line_id: string }>(
            `SELECT pa.bill_line_id
             FROM payment_allocations pa
             JOIN payments p ON p.id = pa.payment_id
             WHERE pa.bill_line_id = ANY($1::uuid[])
               AND p.status IN ('initiated', 'pending', 'authorized', 'awaiting_cash', 'awaiting_transfer', 'captured', 'partially_refunded')`,
            [claimedIds],
          );
          if (lockedLinesRes.rows.length > 0) {
            throw new AppError({
              code: ErrorCode.CONFLICT_STATE_TRANSITION,
              httpStatus: 409,
              message: 'Selected guest items are already paid or pending payment',
            });
          }
          allocatedLineIds = claimedIds;
        }

        const split = calculateBillSplitAmount(
          calcResult,
          body.mode === 'pay_all'
            ? { mode: 'pay_all' }
            : body.mode === 'equal'
              ? { mode: 'equal', ways: body.ways ?? 2 }
              : body.mode === 'by_item'
                ? { mode: 'by_item', lineIds: allocatedLineIds }
                : body.mode === 'pay_for_others'
                  ? { mode: 'pay_for_others', targetParticipantIds: body.targetParticipantIds ?? [] }
                  : { mode: 'custom', amountMinor: body.customAmountMinor ?? 0 },
        );

        const computedTipMinor = computeRoundUpTipMinor(
          split.amountMinor,
          body.tipMinor,
          body.roundUpToMinor,
        );

        let verifiedTipRecipientUserId: string | null = null;
        if (body.tipRecipientUserId !== undefined) {
          const staffRes = await client.query<{ user_id: string }>(
            `SELECT user_id FROM memberships
             WHERE user_id = $1 AND tenant_id = $2 AND (venue_id IS NULL OR venue_id = $3)
             LIMIT 1`,
            [body.tipRecipientUserId, guest.tenantId, guest.venueId],
          );
          if (staffRes.rows[0] === undefined) {
            throw new AppError({
              code: ErrorCode.VALIDATION_ERROR,
              httpStatus: 400,
              message: 'Selected tip recipient is not a staff member at this venue',
            });
          }
          verifiedTipRecipientUserId = body.tipRecipientUserId;
        }

        const venueRes = await client.query<{ name: string; features: Record<string, unknown> | null }>(
          `SELECT v.name, vs.features
           FROM venues v
           LEFT JOIN venue_settings vs ON vs.venue_id = v.id
           WHERE v.id = $1`,
          [guest.venueId],
        );
        const venueRow = venueRes.rows[0];

        return {
          synced,
          amountMinor: split.amountMinor,
          tipMinor: computedTipMinor,
          tipRecipientUserId: verifiedTipRecipientUserId,
          allocatedLineIds,
          venueName: venueRow?.name ?? 'TableFlow Venue',
          venueFeatures: venueRow?.features ?? {},
        };
      });

      const providerName: PaymentProviderName =
        body.method === 'cash' || body.method === 'bank_transfer'
          ? 'manual'
          : body.method === 'upi' && deps.env.RAZORPAY_KEY_ID !== undefined && deps.env.RAZORPAY_KEY_ID.length > 0
            ? 'razorpay'
            : deps.paymentRegistry.defaultProvider;

      const provider = deps.paymentRegistry.get(providerName);
      const intent = await provider.createIntent({
        paymentId,
        billId: prepared.synced.bill.id,
        venueId: guest.venueId,
        amountMinor: prepared.amountMinor,
        tipMinor: prepared.tipMinor,
        currency: prepared.synced.bill.currency,
        method: body.method,
        idempotencyKey,
      });

      const finalBill = await withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const trans =
          intent.status === 'awaiting_cash'
            ? transitionPayment('initiated', { type: 'START_CASH' })
            : intent.status === 'awaiting_transfer'
              ? transitionPayment('initiated', { type: 'START_TRANSFER' })
              : transitionPayment('initiated', { type: 'SUBMIT_PROVIDER' });

        const nextStatus: PaymentStatus = trans.ok ? trans.state : intent.status;

        await client.query(
          `INSERT INTO payments (
             id, tenant_id, venue_id, bill_id, participant_id, method, provider, provider_ref,
             amount_minor, tip_minor, currency, status, idempotency_key
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            paymentId,
            guest.tenantId,
            guest.venueId,
            prepared.synced.bill.id,
            guest.participantId,
            body.method,
            intent.provider,
            intent.providerRef,
            prepared.amountMinor,
            prepared.tipMinor,
            prepared.synced.bill.currency,
            nextStatus,
            idempotencyKey,
          ],
        );

        if (prepared.allocatedLineIds.length > 0) {
          const weights = prepared.allocatedLineIds.map((lid) => {
            const line = prepared.synced.bill.lines.find((l) => l.id === lid);
            return line !== undefined ? Math.max(1, line.amountMinor) : 1;
          });
          const shares = allocateLargestRemainder(prepared.amountMinor, weights);
          for (let i = 0; i < prepared.allocatedLineIds.length; i += 1) {
            const lid = prepared.allocatedLineIds[i];
            if (lid === undefined) {
              continue;
            }
            await client.query(
              `INSERT INTO payment_allocations (id, tenant_id, payment_id, bill_line_id, amount_minor)
               VALUES ($1, $2, $3, $4, $5)`,
              [uuidv7(), guest.tenantId, paymentId, lid, shares[i] ?? 0],
            );
          }
        }

        if (
          prepared.synced.context.sessionStatus === 'open' ||
          prepared.synced.context.sessionStatus === 'ordering'
        ) {
          await client.query(`UPDATE table_sessions SET status = 'paying', updated_at = NOW() WHERE id = $1`, [
            guest.sessionId,
          ]);
        }

        if (prepared.synced.context.tableStatus === 'occupied' || prepared.synced.context.tableStatus === 'needs_help') {
          await client.query(`UPDATE tables SET status = 'paying', updated_at = NOW() WHERE id = $1`, [
            guest.tableId,
          ]);
          await client.query(
            `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
             VALUES ($1, $2, $3, $4, 'table.status_changed', $5::jsonb)`,
            [
              uuidv7(),
              guest.tenantId,
              guest.venueId,
              `venue:${guest.venueId}:floor`,
              JSON.stringify({
                tableId: guest.tableId,
                from: prepared.synced.context.tableStatus,
                to: 'paying',
              }),
            ],
          );
        }

        if (body.method === 'cash') {
          const reqId = uuidv7();
          const formatted = formatMinorCurrency(
            prepared.amountMinor + prepared.tipMinor,
            prepared.synced.bill.currency,
          );
          await client.query(
            `INSERT INTO service_requests (id, tenant_id, venue_id, session_id, table_id, type, note, status)
             VALUES ($1, $2, $3, $4, $5, 'bill_help', $6, 'open')`,
            [
              reqId,
              guest.tenantId,
              guest.venueId,
              guest.sessionId,
              guest.tableId,
              `Cash payment — collect ${formatted}`,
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
              JSON.stringify({ requestId: reqId, tableId: guest.tableId, type: 'bill_help' }),
            ],
          );
        }

        if (prepared.tipMinor > 0) {
          await client.query(
            `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
             VALUES ($1, $2, $3, 'guest', 'payment.tip_routed', 'payment', $4, $5::jsonb, $6)`,
            [
              uuidv7(),
              guest.tenantId,
              guest.participantId,
              paymentId,
              JSON.stringify({
                tipMinor: prepared.tipMinor,
                routing: prepared.tipRecipientUserId !== null ? 'staff_recipient' : 'table_pool',
                tipRecipientUserId: prepared.tipRecipientUserId,
                roundUpToMinor: body.roundUpToMinor ?? null,
              }),
              request.ip,
            ],
          );
        }

        const pendPayload = JSON.stringify({
          paymentId,
          billId: prepared.synced.bill.id,
          amountMinor: prepared.amountMinor + prepared.tipMinor,
        });
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
             ($1, $2, $3, $4, 'payment.pending', $5::jsonb),
             ($6, $2, $3, $7, 'payment.pending', $5::jsonb)`,
          [
            uuidv7(),
            guest.tenantId,
            guest.venueId,
            `session:${guest.sessionId}`,
            pendPayload,
            uuidv7(),
            `venue:${guest.venueId}:floor`,
          ],
        );

        const reloaded = await syncAndLoadBill(client, { sessionId: guest.sessionId, lock: false });
        return reloaded.bill;
      });

      let transferInstructions: BankTransferInstructions | undefined;
      if (body.method === 'bank_transfer') {
        const rawBt = prepared.venueFeatures['bankTransfer'];
        const btConfig =
          typeof rawBt === 'object' && rawBt !== null
            ? (rawBt as Record<string, unknown>)
            : {};
        const accountName =
          typeof btConfig['accountName'] === 'string' && btConfig['accountName'].length > 0
            ? btConfig['accountName']
            : prepared.venueName;
        const accountNumberOrIban =
          typeof btConfig['accountNumber'] === 'string' && btConfig['accountNumber'].length > 0
            ? btConfig['accountNumber']
            : 'TF-ESCROW-0001';
        const bankCode =
          typeof btConfig['bankCode'] === 'string' && btConfig['bankCode'].length > 0
            ? btConfig['bankCode']
            : 'HDFC0000001';
        const upiId =
          typeof btConfig['upiId'] === 'string' && btConfig['upiId'].length > 0
            ? btConfig['upiId']
            : null;
        const totalPayable = ((prepared.amountMinor + prepared.tipMinor) / 100).toFixed(2);
        const qrPayload =
          upiId !== null
            ? `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(accountName)}&am=${totalPayable}&cu=${encodeURIComponent(finalBill.currency)}&tr=${encodeURIComponent(intent.providerRef)}`
            : `BANK:${bankCode}:${accountNumberOrIban}:${intent.providerRef}:${totalPayable}`;
        transferInstructions = {
          accountName,
          accountNumberOrIban,
          bankCode,
          upiId,
          qrPayload,
          referenceCode: intent.providerRef,
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        };
      }

      return reply.code(201).send({
        payment: {
          id: paymentId,
          billId: finalBill.id,
          method: body.method,
          provider: intent.provider,
          providerRef: intent.providerRef,
          amountMinor: prepared.amountMinor,
          tipMinor: prepared.tipMinor,
          status: intent.status,
          clientSecret: intent.clientSecret ?? null,
          ...(transferInstructions !== undefined ? { transferInstructions } : {}),
        },
        bill: finalBill,
      });
    },
  );

  typed.get(
    '/v1/guest/payments/:id',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-billing'],
        summary: 'Check guest payment status',
        params: z.object({ id: UuidSchema }),
        response: {
          200: z.object({
            id: UuidSchema,
            billId: UuidSchema,
            method: z.string(),
            provider: z.string(),
            amountMinor: z.number().int().nonnegative(),
            tipMinor: z.number().int().nonnegative(),
            status: z.string(),
            capturedAt: z.string().nullable(),
          }),
        },
      },
    },
    async (request) => {
      const guest = requireGuest(request);
      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const res = await client.query<{
          id: string;
          bill_id: string;
          method: string;
          provider: string;
          amount_minor: string;
          tip_minor: string;
          status: string;
          captured_at: Date | null;
        }>(
          `SELECT p.id, p.bill_id, p.method, p.provider, p.amount_minor, p.tip_minor, p.status, p.captured_at
           FROM payments p
           JOIN bills b ON b.id = p.bill_id
           WHERE p.id = $1 AND b.session_id = $2`,
          [request.params.id, guest.sessionId],
        );
        const row = res.rows[0];
        if (row === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Payment not found' });
        }
        return {
          id: row.id,
          billId: row.bill_id,
          method: row.method,
          provider: row.provider,
          amountMinor: Number(row.amount_minor),
          tipMinor: Number(row.tip_minor),
          status: row.status,
          capturedAt: row.captured_at?.toISOString() ?? null,
        };
      });
    },
  );

  // -------------------------------------------------------------------------
  // Cashier / Staff Billing Routes
  // -------------------------------------------------------------------------

  typed.get(
    '/v1/bills',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.BILL_VIEW] } },
      schema: {
        tags: ['cashier'],
        summary: 'List venue bills (optionally filtered by status)',
        querystring: z.object({
          venueId: UuidSchema.optional(),
          status: z.enum(['open', 'partially_paid', 'paid', 'void']).optional(),
        }),
        response: { 200: z.object({ items: z.array(BillListSummarySchema) }) },
      },
    },
    async (request) => {
      const actor = requireStaff(request);
      return withTenantDb(deps.pool, actor.tenantId, async (client) => {
        const venueId = await resolveVenueIdForStaff(client, actor.venueId, request.query.venueId);
        // Ensure active sessions have up-to-date synced bills
        const activeSessionsRes = await client.query<{ id: string }>(
          `SELECT id FROM table_sessions WHERE venue_id = $1 AND status IN ('open', 'ordering', 'paying')`,
          [venueId],
        );
        for (const s of activeSessionsRes.rows) {
          await syncAndLoadBill(client, { sessionId: s.id, lock: false });
        }

        const params: unknown[] = [venueId];
        let statusClause = '';
        if (request.query.status !== undefined) {
          params.push(request.query.status);
          statusClause = `AND b.status = $${params.length}`;
        }

        const rows = await client.query<{
          id: string;
          venue_id: string;
          session_id: string;
          table_code: string;
          table_label: string;
          currency: string;
          total_minor: string;
          paid_minor: string;
          balance_minor: string;
          status: string;
          open_cash_pending_count: number;
          updated_at: Date;
        }>(
          `SELECT b.id, b.venue_id, b.session_id, t.code AS table_code, t.label AS table_label,
                  b.currency, b.total_minor, b.paid_minor, b.balance_minor, b.status, b.updated_at,
                  COALESCE(
                    (SELECT COUNT(*)::int FROM payments p
                     WHERE p.bill_id = b.id AND p.status IN ('awaiting_cash', 'awaiting_transfer')),
                    0
                  ) AS open_cash_pending_count
           FROM bills b
           JOIN table_sessions s ON s.id = b.session_id
           JOIN tables t ON t.id = s.table_id
           WHERE b.venue_id = $1 ${statusClause}
           ORDER BY b.updated_at DESC
           LIMIT 100`,
          params,
        );

        return {
          items: rows.rows.map((r) => ({
            id: r.id,
            venueId: r.venue_id,
            sessionId: r.session_id,
            tableCode: r.table_code,
            tableLabel: r.table_label,
            currency: r.currency,
            totalMinor: Number(r.total_minor),
            paidMinor: Number(r.paid_minor),
            balanceMinor: Number(r.balance_minor),
            status: r.status,
            openCashPendingCount: r.open_cash_pending_count,
            updatedAt: r.updated_at.toISOString(),
          })),
        };
      });
    },
  );

  typed.get(
    '/v1/bills/:id',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.BILL_VIEW] } },
      schema: {
        tags: ['cashier'],
        summary: 'Load detailed bill with line items, adjustments, and payments',
        params: z.object({ id: UuidSchema }),
        response: { 200: BillViewSchema },
      },
    },
    async (request) => {
      const actor = requireStaff(request);
      return withTenantDb(deps.pool, actor.tenantId, async (client) => {
        const res = await client.query<{ session_id: string; venue_id: string }>(
          `SELECT session_id, venue_id FROM bills WHERE id = $1`,
          [request.params.id],
        );
        const row = res.rows[0];
        if (row === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Bill not found' });
        }
        if (actor.venueId !== null && actor.venueId !== row.venue_id) {
          throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden venue scope' });
        }
        const synced = await syncAndLoadBill(client, { sessionId: row.session_id, lock: false });
        return synced.bill;
      });
    },
  );

  const captureManualPayment = async (
    actorTenantId: string,
    actorVenueId: string | null,
    actorUserId: string,
    paymentId: string,
    ip: string,
    receivedAmountMinor?: number,
  ): Promise<BillView> => {
    return withTenantDb(deps.pool, actorTenantId, async (client) => {
      const pRes = await client.query<{
        id: string;
        tenant_id: string;
        venue_id: string;
        bill_id: string;
        session_id: string;
        amount_minor: string;
        tip_minor: string;
        status: PaymentStatus;
      }>(
        `SELECT p.id, p.tenant_id, p.venue_id, p.bill_id, b.session_id, p.amount_minor, p.tip_minor, p.status
         FROM payments p
         JOIN bills b ON b.id = p.bill_id
         WHERE p.id = $1
         FOR UPDATE OF p`,
        [paymentId],
      );
      const pRow = pRes.rows[0];
      if (pRow === undefined) {
        throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Payment not found' });
      }
      if (actorVenueId !== null && actorVenueId !== pRow.venue_id) {
        throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden venue scope' });
      }

      const trans = transitionPayment(pRow.status, { type: 'CAPTURE' });
      if (!trans.ok) {
        throw new AppError({
          code: ErrorCode.CONFLICT_STATE_TRANSITION,
          httpStatus: 409,
          message: trans.error.reason,
        });
      }

      const origAmountMinor = Number(pRow.amount_minor);
      const origTipMinor = Number(pRow.tip_minor);
      const expectedTotalMinor = origAmountMinor + origTipMinor;
      const receivedMinor = receivedAmountMinor ?? expectedTotalMinor;
      const appliedBillMinor = Math.min(origAmountMinor, receivedMinor);
      const appliedTipMinor = Math.min(origTipMinor, Math.max(0, receivedMinor - appliedBillMinor));
      const changeMinor = Math.max(0, receivedMinor - expectedTotalMinor);
      const shortPayMinor = Math.max(0, expectedTotalMinor - receivedMinor);

      await client.query(
        `UPDATE payments
         SET amount_minor = $2, tip_minor = $3, status = $4, captured_at = NOW()
         WHERE id = $1`,
        [pRow.id, appliedBillMinor, appliedTipMinor, trans.state],
      );

      await client.query(
        `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, before_json, after_json, ip)
         VALUES ($1, $2, $3, 'user', 'payment.capture_cash', 'payment', $4, $5::jsonb, $6::jsonb, $7)`,
        [
          uuidv7(),
          pRow.tenant_id,
          actorUserId,
          pRow.id,
          JSON.stringify({ status: pRow.status, expectedMinor: expectedTotalMinor }),
          JSON.stringify({
            status: trans.state,
            receivedMinor,
            appliedBillMinor,
            appliedTipMinor,
            changeMinor,
            shortPayMinor,
          }),
          ip,
        ],
      );

      const synced = await applyCapturedPaymentEffects(client, {
        id: pRow.id,
        tenantId: pRow.tenant_id,
        venueId: pRow.venue_id,
        billId: pRow.bill_id,
        sessionId: pRow.session_id,
        amountMinor: appliedBillMinor,
      });
      return {
        ...synced.bill,
        lastCashCapture: {
          expectedMinor: expectedTotalMinor,
          receivedMinor,
          changeMinor,
          shortPayMinor,
        },
      };
    });
  };

  typed.post(
    '/v1/cashier/payments/:id/capture-cash',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.PAYMENT_TAKE_CASH] } },
      schema: {
        tags: ['cashier'],
        summary: 'Confirm receipt of awaiting_cash or awaiting_transfer payment (with change & short-pay calculation)',
        params: z.object({ id: UuidSchema }),
        body: CashierCaptureCashSchema,
        response: { 200: BillViewSchema },
      },
    },
    async (request) => {
      const actor = requireStaff(request);
      const staffUserId = actor.userId;
      return captureManualPayment(
        actor.tenantId,
        actor.venueId,
        staffUserId,
        request.params.id,
        request.ip,
        request.body?.receivedAmountMinor,
      );
    },
  );

  typed.post(
    '/v1/cashier/bills/:id/adjust',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.BILL_ADJUST] } },
      schema: {
        tags: ['cashier'],
        summary: 'Apply discount, comp, or manual adjustment to a bill',
        params: z.object({ id: UuidSchema }),
        body: CashierAdjustmentCreateSchema,
        response: { 200: BillViewSchema },
      },
    },
    async (request) => {
      const actor = requireStaff(request);

      if (request.body.kind === 'comp') {
        assertPermission(actor.role, Permission.BILL_COMP);
      } else if (request.body.kind === 'discount') {
        assertPermission(actor.role, Permission.BILL_DISCOUNT);
      }

      return withTenantDb(deps.pool, actor.tenantId, async (client) => {
        const bRes = await client.query<{
          id: string;
          venue_id: string;
          session_id: string;
          balance_minor: string;
          status: string;
        }>(`SELECT id, venue_id, session_id, balance_minor, status FROM bills WHERE id = $1 FOR UPDATE`, [
          request.params.id,
        ]);
        const bRow = bRes.rows[0];
        if (bRow === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Bill not found' });
        }
        if (actor.venueId !== null && actor.venueId !== bRow.venue_id) {
          throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden venue scope' });
        }
        if (bRow.status === 'void') {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'Cannot adjust a voided bill',
          });
        }

        const before = await syncAndLoadBill(client, { sessionId: bRow.session_id, lock: true });
        if (request.body.amountMinor > before.bill.balanceMinor) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: `Adjustment (${request.body.amountMinor}) exceeds unpaid bill balance (${before.bill.balanceMinor}); refund existing payments first`,
          });
        }

        const adjId = uuidv7();
        await client.query(
          `INSERT INTO bill_adjustments (id, tenant_id, bill_id, kind, amount_minor, reason, applied_by_user_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            adjId,
            actor.tenantId,
            bRow.id,
            request.body.kind,
            request.body.amountMinor,
            request.body.reason,
            actor.userId,
          ],
        );

        const after = await syncAndLoadBill(client, { sessionId: bRow.session_id, lock: true });

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, before_json, after_json, ip)
           VALUES ($1, $2, $3, 'user', 'bill.adjust', 'bill', $4, $5::jsonb, $6::jsonb, $7)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            bRow.id,
            JSON.stringify({ totalMinor: before.bill.totalMinor, discountMinor: before.bill.discountMinor }),
            JSON.stringify({
              adjustmentId: adjId,
              kind: request.body.kind,
              amountMinor: request.body.amountMinor,
              reason: request.body.reason,
              totalMinor: after.bill.totalMinor,
              discountMinor: after.bill.discountMinor,
            }),
            request.ip,
          ],
        );

        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'bill.updated', $5::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            bRow.venue_id,
            `session:${bRow.session_id}`,
            JSON.stringify({
              billId: after.bill.id,
              version: after.bill.version,
              balanceMinor: after.bill.balanceMinor,
            }),
          ],
        );

        return after.bill;
      });
    },
  );

  typed.post(
    '/v1/cashier/bills/:id/void',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.BILL_VOID] } },
      schema: {
        tags: ['cashier'],
        summary: 'Void an unpaid bill (manager/owner only)',
        params: z.object({ id: UuidSchema }),
        body: CashierVoidBillSchema,
        response: { 200: BillViewSchema },
      },
    },
    async (request) => {
      const actor = requireStaff(request);
      return withTenantDb(deps.pool, actor.tenantId, async (client) => {
        const syncedCheck = await client.query<{
          id: string;
          venue_id: string;
          session_id: string;
          status: 'open' | 'partially_paid' | 'paid' | 'void';
          paid_minor: string;
        }>(`SELECT id, venue_id, session_id, status, paid_minor FROM bills WHERE id = $1 FOR UPDATE`, [
          request.params.id,
        ]);
        const bRow = syncedCheck.rows[0];
        if (bRow === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Bill not found' });
        }
        if (actor.venueId !== null && actor.venueId !== bRow.venue_id) {
          throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden venue scope' });
        }
        if (Number(bRow.paid_minor) > 0) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'Refund captured payments before voiding the bill',
          });
        }
        const trans = transitionBill(bRow.status, {
          type: 'VOID_BILL',
          reason: request.body.reason,
          canVoid: true,
        });
        if (!trans.ok) {
          throw new AppError({ code: ErrorCode.CONFLICT_STATE_TRANSITION, httpStatus: 409, message: trans.error.reason });
        }
        await client.query(`UPDATE bills SET status = $2, version = version + 1, updated_at = NOW() WHERE id = $1`, [
          bRow.id,
          trans.state,
        ]);
        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, before_json, after_json, ip)
           VALUES ($1, $2, $3, 'user', 'bill.void', 'bill', $4, $5::jsonb, $6::jsonb, $7)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            bRow.id,
            JSON.stringify({ status: bRow.status }),
            JSON.stringify({ status: 'void', reason: request.body.reason }),
            request.ip,
          ],
        );
        const reloaded = await syncAndLoadBill(client, { sessionId: bRow.session_id, lock: false });
        return reloaded.bill;
      });
    },
  );

  typed.post(
    '/v1/cashier/payments/:id/refund',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.PAYMENT_REFUND] } },
      schema: {
        tags: ['cashier'],
        summary: 'Issue full or partial refund for a captured payment (manager/owner only)',
        params: z.object({ id: UuidSchema }),
        body: CashierRefundCreateSchema,
        response: {
          200: z.object({
            refundId: UuidSchema,
            paymentId: UuidSchema,
            amountMinor: z.number().int().positive(),
            paymentStatus: z.string(),
            bill: BillViewSchema,
          }),
        },
      },
    },
    async (request) => {
      const actor = requireStaff(request);

      const paymentInfo = await withTenantDb(deps.pool, actor.tenantId, async (client) => {
        const res = await client.query<{
          id: string;
          venue_id: string;
          bill_id: string;
          session_id: string;
          provider: string;
          provider_ref: string | null;
          amount_minor: string;
          tip_minor: string;
          status: PaymentStatus;
          refunded_so_far: string;
        }>(
          `SELECT p.id, p.venue_id, p.bill_id, b.session_id, p.provider, p.provider_ref,
                  p.amount_minor, p.tip_minor, p.status,
                  COALESCE((SELECT SUM(r.amount_minor) FROM refunds r WHERE r.payment_id = p.id AND r.status = 'succeeded'), 0)::bigint AS refunded_so_far
           FROM payments p
           JOIN bills b ON b.id = p.bill_id
           WHERE p.id = $1`,
          [request.params.id],
        );
        const p = res.rows[0];
        if (p === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Payment not found' });
        }
        if (actor.venueId !== null && actor.venueId !== p.venue_id) {
          throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden venue scope' });
        }
        const totalCharged = Number(p.amount_minor) + Number(p.tip_minor);
        const refundedSoFar = Number(p.refunded_so_far);
        const remainingRefundable = totalCharged - refundedSoFar;
        if (p.status !== 'captured' && p.status !== 'partially_refunded') {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: `Cannot refund payment in "${p.status}" state`,
          });
        }
        if (request.body.amountMinor > remainingRefundable) {
          throw new AppError({
            code: ErrorCode.VALIDATION_ERROR,
            httpStatus: 400,
            message: `Refund amount (${request.body.amountMinor}) exceeds remaining refundable amount (${remainingRefundable})`,
          });
        }
        return {
          ...p,
          totalCharged,
          refundedSoFar,
          isFull: refundedSoFar + request.body.amountMinor === totalCharged,
        };
      });

      const providerName: PaymentProviderName =
        paymentInfo.provider === 'stripe' ||
        paymentInfo.provider === 'razorpay' ||
        paymentInfo.provider === 'manual'
          ? paymentInfo.provider
          : 'mock';
      const provider = deps.paymentRegistry.get(providerName);
      const refundResult = await provider.refund({
        providerRef: paymentInfo.provider_ref ?? paymentInfo.id,
        amountMinor: request.body.amountMinor,
        reason: request.body.reason,
      });

      return withTenantDb(deps.pool, actor.tenantId, async (client) => {
        const lockRes = await client.query<{ status: PaymentStatus }>(
          `SELECT status FROM payments WHERE id = $1 FOR UPDATE`,
          [paymentInfo.id],
        );
        const currentStatus = lockRes.rows[0]?.status ?? paymentInfo.status;
        const trans = transitionPayment(currentStatus, {
          type: paymentInfo.isFull ? 'REFUND_FULL' : 'REFUND_PARTIAL',
        });
        if (!trans.ok) {
          throw new AppError({ code: ErrorCode.CONFLICT_STATE_TRANSITION, httpStatus: 409, message: trans.error.reason });
        }

        const refundId = uuidv7();
        await client.query(
          `INSERT INTO refunds (id, tenant_id, payment_id, amount_minor, reason, issued_by_user_id, provider_ref, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            refundId,
            actor.tenantId,
            paymentInfo.id,
            request.body.amountMinor,
            request.body.reason,
            actor.userId,
            refundResult.refundRef,
            'succeeded',
          ],
        );

        await client.query(`UPDATE payments SET status = $2 WHERE id = $1`, [
          paymentInfo.id,
          trans.state,
        ]);

        const updatedBill = await syncAndLoadBill(client, { sessionId: paymentInfo.session_id, lock: true });

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, before_json, after_json, ip)
           VALUES ($1, $2, $3, 'user', 'payment.refund', 'payment', $4, $5::jsonb, $6::jsonb, $7)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            paymentInfo.id,
            JSON.stringify({ status: currentStatus }),
            JSON.stringify({
              refundId,
              amountMinor: request.body.amountMinor,
              reason: request.body.reason,
              status: trans.state,
            }),
            request.ip,
          ],
        );

        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
             ($1, $2, $3, $4, 'payment.refunded', $5::jsonb),
             ($6, $2, $3, $4, 'bill.updated', $7::jsonb)`,
          [
            uuidv7(),
            actor.tenantId,
            paymentInfo.venue_id,
            `session:${paymentInfo.session_id}`,
            JSON.stringify({
              paymentId: paymentInfo.id,
              refundId,
              amountMinor: request.body.amountMinor,
            }),
            uuidv7(),
            JSON.stringify({
              billId: updatedBill.bill.id,
              version: updatedBill.bill.version,
              balanceMinor: updatedBill.bill.balanceMinor,
            }),
          ],
        );

        return {
          refundId,
          paymentId: paymentInfo.id,
          amountMinor: request.body.amountMinor,
          paymentStatus: trans.state,
          bill: updatedBill.bill,
        };
      });
    },
  );

  typed.get(
    '/v1/cashier/reconciliation',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.BILL_VIEW] } },
      schema: {
        tags: ['cashier'],
        summary: 'Cash & payment method end-of-day reconciliation summary',
        querystring: z.object({
          venueId: UuidSchema.optional(),
          hours: z.coerce.number().int().min(1).max(720).default(24),
        }),
        response: { 200: CashierReconciliationSchema },
      },
    },
    async (request) => {
      const actor = requireStaff(request);
      return withTenantDb(deps.pool, actor.tenantId, async (client) => {
        const venueId = await resolveVenueIdForStaff(client, actor.venueId, request.query.venueId);
        return computeCashierReconciliationSummary(client, venueId, request.query.hours);
      });
    },
  );

  typed.post(
    '/v1/cashier/reconciliation',
    {
      config: {
        auth: { kind: 'staff', permissions: [Permission.BILL_VIEW, Permission.REPORTS_VIEW] },
      },
      schema: {
        tags: ['cashier'],
        summary: 'Record end-of-day counted cash reconciliation and variance',
        body: CashierReconciliationSubmitSchema,
        response: { 201: CashierReconciliationRecordSchema },
      },
    },
    async (request, reply) => {
      const actor = requireStaff(request);
      const record = await withTenantDb(deps.pool, actor.tenantId, async (client) => {
        const venueId = await resolveVenueIdForStaff(client, actor.venueId, request.body.venueId);
        const summary = await computeCashierReconciliationSummary(client, venueId, request.body.hours);
        const varianceMinor = request.body.countedCashMinor - summary.expectedCashMinor;
        const recId = uuidv7();

        const insRes = await client.query<{ created_at: Date }>(
          `INSERT INTO cash_reconciliations (
             id, tenant_id, venue_id, submitted_by_user_id, from_at, to_at,
             expected_cash_minor, counted_cash_minor, variance_minor, notes
           )
           VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7, $8, $9, $10)
           RETURNING created_at`,
          [
            recId,
            actor.tenantId,
            venueId,
            actor.userId,
            summary.from,
            summary.to,
            summary.expectedCashMinor,
            request.body.countedCashMinor,
            varianceMinor,
            request.body.notes ?? null,
          ],
        );

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
           VALUES ($1, $2, $3, 'staff', 'cashier.reconcile', 'cash_reconciliation', $4, $5::jsonb, $6)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            recId,
            JSON.stringify({
              venueId,
              expectedCashMinor: summary.expectedCashMinor,
              countedCashMinor: request.body.countedCashMinor,
              varianceMinor,
            }),
            request.ip,
          ],
        );

        return {
          id: recId,
          venueId,
          submittedByUserId: actor.userId,
          fromAt: summary.from,
          toAt: summary.to,
          expectedCashMinor: summary.expectedCashMinor,
          countedCashMinor: request.body.countedCashMinor,
          varianceMinor,
          notes: request.body.notes ?? null,
          createdAt: (insRes.rows[0]?.created_at ?? new Date()).toISOString(),
        };
      });
      return reply.code(201).send(record);
    },
  );

  // -------------------------------------------------------------------------
  // Webhooks (encapsulated raw-body JSON parser + HMAC verification)
  // -------------------------------------------------------------------------

  void app.register(async (webhookScope) => {
    webhookScope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_req, body, done) => {
        done(null, body);
      },
    );

    const typedWebhook = webhookScope.withTypeProvider<ZodTypeProvider>();
    typedWebhook.post(
      '/v1/webhooks/:provider',
      {
        config: { auth: { kind: 'public' } },
        schema: {
          tags: ['webhooks'],
          summary: 'Verified payment provider webhook handler (raw body HMAC + idempotent dedupe)',
          params: z.object({ provider: z.enum(['mock', 'stripe', 'razorpay']) }),
          response: {
            200: z.object({
              received: z.boolean(),
              duplicate: z.boolean(),
              ignored: z.boolean(),
              status: z.string(),
            }),
          },
        },
      },
      async (request) => {
        const providerName = request.params.provider;
        const provider = deps.paymentRegistry.get(providerName);
        const rawBody = Buffer.isBuffer(request.body)
          ? request.body
          : Buffer.from(
              typeof request.body === 'string' ? request.body : JSON.stringify(request.body ?? {}),
              'utf8',
            );

        const signatureHeader =
          providerName === 'stripe'
            ? typeof request.headers['stripe-signature'] === 'string'
              ? request.headers['stripe-signature']
              : ''
            : providerName === 'razorpay'
              ? typeof request.headers['x-razorpay-signature'] === 'string'
                ? request.headers['x-razorpay-signature']
                : ''
              : '';

        const verified = provider.verifyWebhook({ rawBody, signatureHeader });

        return withSystemDb(deps.pool, async (client) => {
          const dedupeRes = await client.query<{ id: string }>(
            `INSERT INTO webhook_events (id, provider, event_id, type, payload)
             VALUES ($1, $2, $3, $4, $5::jsonb)
             ON CONFLICT (provider, event_id) DO NOTHING
             RETURNING id`,
            [
              uuidv7(),
              providerName,
              verified.eventId,
              verified.type,
              JSON.stringify(verified.payload),
            ],
          );

          const webhookRowId = dedupeRes.rows[0]?.id;
          if (webhookRowId === undefined) {
            return {
              received: true,
              duplicate: true,
              ignored: false,
              status: 'duplicate_ignored',
            };
          }

          const payRes = await client.query<{
            id: string;
            tenant_id: string;
            venue_id: string;
            bill_id: string;
            session_id: string;
            amount_minor: string;
            status: PaymentStatus;
          }>(
            `SELECT p.id, p.tenant_id, p.venue_id, p.bill_id, b.session_id, p.amount_minor, p.status
             FROM payments p
             JOIN bills b ON b.id = p.bill_id
             WHERE p.provider = $1 AND p.provider_ref = $2
             FOR UPDATE OF p`,
            [providerName, verified.providerRef],
          );

          const payRow = payRes.rows[0];
          if (payRow === undefined) {
            await client.query(
              `UPDATE webhook_events SET processed_at = NOW(), error = $2 WHERE id = $1`,
              [webhookRowId, `Payment not found for ${providerName}:${verified.providerRef}`],
            );
            return {
              received: true,
              duplicate: false,
              ignored: true,
              status: 'payment_not_found',
            };
          }

          if (verified.status === 'captured') {
            const trans = transitionPayment(payRow.status, { type: 'CAPTURE' });
            if (!trans.ok) {
              await client.query(
                `UPDATE webhook_events SET processed_at = NOW(), error = $2 WHERE id = $1`,
                [webhookRowId, trans.error.reason],
              );
              return {
                received: true,
                duplicate: false,
                ignored: true,
                status: payRow.status,
              };
            }

            await client.query(
              `UPDATE payments SET status = $2, captured_at = NOW() WHERE id = $1`,
              [payRow.id, trans.state],
            );

            await applyCapturedPaymentEffects(client, {
              id: payRow.id,
              tenantId: payRow.tenant_id,
              venueId: payRow.venue_id,
              billId: payRow.bill_id,
              sessionId: payRow.session_id,
              amountMinor: Number(payRow.amount_minor),
            });

            await client.query(`UPDATE webhook_events SET processed_at = NOW() WHERE id = $1`, [
              webhookRowId,
            ]);
            return {
              received: true,
              duplicate: false,
              ignored: false,
              status: trans.state,
            };
          }

          if (verified.status === 'failed' || verified.status === 'canceled') {
            const eventType = verified.status === 'canceled' ? 'CANCEL' : 'FAIL';
            const trans = transitionPayment(payRow.status, { type: eventType });
            if (!trans.ok) {
              await client.query(
                `UPDATE webhook_events SET processed_at = NOW(), error = $2 WHERE id = $1`,
                [webhookRowId, `Out-of-order ${verified.status} event ignored for status=${payRow.status}`],
              );
              return {
                received: true,
                duplicate: false,
                ignored: true,
                status: payRow.status,
              };
            }

            await client.query(
              `UPDATE payments SET status = $2, failure_code = $3 WHERE id = $1`,
              [payRow.id, trans.state, verified.failureCode ?? `provider_${verified.status}`],
            );

            const synced = await syncAndLoadBill(client, { sessionId: payRow.session_id, lock: true });
            await client.query(
              `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
                 ($1, $2, $3, $4, 'payment.failed', $5::jsonb),
                 ($6, $2, $3, $4, 'bill.updated', $7::jsonb)`,
              [
                uuidv7(),
                payRow.tenant_id,
                payRow.venue_id,
                `session:${payRow.session_id}`,
                JSON.stringify({
                  paymentId: payRow.id,
                  failureCode: verified.failureCode ?? `provider_${verified.status}`,
                }),
                uuidv7(),
                JSON.stringify({
                  billId: synced.bill.id,
                  version: synced.bill.version,
                  balanceMinor: synced.bill.balanceMinor,
                }),
              ],
            );

            await client.query(`UPDATE webhook_events SET processed_at = NOW() WHERE id = $1`, [
              webhookRowId,
            ]);
            return {
              received: true,
              duplicate: false,
              ignored: false,
              status: trans.state,
            };
          }

          if (verified.status === 'disputed') {
            await client.query(
              `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json)
               VALUES ($1, $2, NULL, 'system', 'payment.disputed', 'payment', $3, $4::jsonb)`,
              [
                uuidv7(),
                payRow.tenant_id,
                payRow.id,
                JSON.stringify({
                  provider: providerName,
                  providerRef: verified.providerRef,
                  eventId: verified.eventId,
                }),
              ],
            );
            await client.query(
              `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
               VALUES ($1, $2, $3, $4, 'payment.disputed', $5::jsonb)`,
              [
                uuidv7(),
                payRow.tenant_id,
                payRow.venue_id,
                `venue:${payRow.venue_id}:floor`,
                JSON.stringify({
                  paymentId: payRow.id,
                  billId: payRow.bill_id,
                  provider: providerName,
                  providerRef: verified.providerRef,
                  eventId: verified.eventId,
                }),
              ],
            );
            await client.query(`UPDATE webhook_events SET processed_at = NOW() WHERE id = $1`, [
              webhookRowId,
            ]);
            return {
              received: true,
              duplicate: false,
              ignored: false,
              status: 'disputed_alerted',
            };
          }

          await client.query(`UPDATE webhook_events SET processed_at = NOW() WHERE id = $1`, [
            webhookRowId,
          ]);
          return {
            received: true,
            duplicate: false,
            ignored: true,
            status: payRow.status,
          };
        });
      },
    );
  });
}
