import { z } from 'zod';
import { UuidSchema } from '../id.js';
import { RoundingPolicySchema } from '../money.js';
import { BillStatusSchema, PaymentStatusSchema } from '../state-machines/index.js';

export const SplitModeSchema = z.enum([
  'pay_all',
  'equal',
  'by_item',
  'custom',
  'pay_for_others',
]);
export type SplitMode = z.infer<typeof SplitModeSchema>;

export const PaymentMethodSchema = z.enum([
  'card',
  'apple_pay',
  'google_pay',
  'upi',
  'cash',
  'bank_transfer',
]);
export type PaymentMethodName = z.infer<typeof PaymentMethodSchema>;

export const BillClaimRequestSchema = z.object({
  billLineId: UuidSchema,
  action: z.enum(['claim', 'release']),
});

export const GuestPaymentIntentCreateSchema = z.object({
  method: PaymentMethodSchema,
  mode: SplitModeSchema.default('pay_all'),
  ways: z.number().int().min(2).max(20).optional(),
  lineIds: z.array(UuidSchema).max(100).optional(),
  targetParticipantIds: z.array(UuidSchema).max(20).optional(),
  customAmountMinor: z.number().int().positive().optional(),
  tipMinor: z.number().int().nonnegative().default(0),
  tipRecipientUserId: UuidSchema.optional(),
  roundUpToMinor: z.number().int().positive().max(10000).optional(),
  billVersion: z.number().int().positive().optional(),
});

export const CashierCaptureCashSchema = z
  .object({
    receivedAmountMinor: z.number().int().positive().optional(),
  })
  .optional();

export const BankTransferInstructionsSchema = z.object({
  accountName: z.string(),
  accountNumberOrIban: z.string(),
  bankCode: z.string(),
  upiId: z.string().nullable().optional(),
  qrPayload: z.string(),
  referenceCode: z.string(),
  expiresAt: z.iso.datetime({ offset: true }),
});
export type BankTransferInstructions = z.infer<typeof BankTransferInstructionsSchema>;

export const CashierVoidBillSchema = z.object({
  reason: z.string().trim().min(1).max(240),
});

export const CashierReconciliationRecordSchema = z.object({
  id: UuidSchema,
  venueId: UuidSchema,
  submittedByUserId: UuidSchema,
  fromAt: z.iso.datetime({ offset: true }),
  toAt: z.iso.datetime({ offset: true }),
  expectedCashMinor: z.number().int().nonnegative(),
  countedCashMinor: z.number().int().nonnegative(),
  varianceMinor: z.number().int(),
  notes: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type CashierReconciliationRecord = z.infer<typeof CashierReconciliationRecordSchema>;

export const CashierReconciliationSubmitSchema = z.object({
  venueId: UuidSchema.optional(),
  hours: z.coerce.number().int().min(1).max(720).default(24),
  countedCashMinor: z.number().int().nonnegative(),
  notes: z.string().trim().max(240).optional(),
});

export const CashierReconciliationSchema = z.object({
  venueId: UuidSchema,
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  totalsByMethod: z.array(
    z.object({
      method: PaymentMethodSchema,
      capturedCount: z.number().int().nonnegative(),
      capturedMinor: z.number().int().nonnegative(),
      tipMinor: z.number().int().nonnegative(),
      refundedMinor: z.number().int().nonnegative(),
    }),
  ),
  expectedCashMinor: z.number().int().nonnegative(),
  openCashPendingMinor: z.number().int().nonnegative(),
  totalCapturedMinor: z.number().int().nonnegative(),
  totalTipMinor: z.number().int().nonnegative(),
  totalRefundedMinor: z.number().int().nonnegative(),
  latestReconciliation: CashierReconciliationRecordSchema.nullable().optional(),
});
export type CashierReconciliation = z.infer<typeof CashierReconciliationSchema>;

export const CashierAdjustmentCreateSchema = z.object({
  kind: z.enum(['discount', 'comp', 'manual']),
  amountMinor: z.number().int().positive(),
  reason: z.string().trim().min(1).max(240),
});

export const CashierRefundCreateSchema = z.object({
  amountMinor: z.number().int().positive(),
  reason: z.string().trim().min(1).max(240),
});

export const BillLineViewSchema = z.object({
  id: UuidSchema,
  orderItemId: UuidSchema,
  description: z.string(),
  qty: z.number().int().positive(),
  amountMinor: z.number().int().nonnegative(),
  taxMinor: z.number().int().nonnegative(),
  taxRateBps: z.number().int().nonnegative(),
  taxInclusive: z.boolean(),
  claimedByParticipantId: UuidSchema.nullable(),
  claimExpiresAt: z.iso.datetime({ offset: true }).nullable(),
  isPaid: z.boolean().optional(),
});
export type BillLineView = z.infer<typeof BillLineViewSchema>;

export const BillPaymentSummarySchema = z.object({
  id: UuidSchema,
  participantId: UuidSchema.nullable(),
  method: PaymentMethodSchema,
  provider: z.string(),
  amountMinor: z.number().int().nonnegative(),
  tipMinor: z.number().int().nonnegative(),
  refundedMinor: z.number().int().nonnegative(),
  status: PaymentStatusSchema,
  createdAt: z.iso.datetime({ offset: true }),
  capturedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type BillPaymentSummary = z.infer<typeof BillPaymentSummarySchema>;

export const BillViewSchema = z.object({
  id: UuidSchema,
  venueId: UuidSchema,
  sessionId: UuidSchema,
  tableCode: z.string(),
  tableLabel: z.string(),
  version: z.number().int().positive(),
  currency: z.string(),
  roundingPolicy: RoundingPolicySchema,
  taxMode: z.enum(['inclusive', 'exclusive']),
  serviceChargeBps: z.number().int().nonnegative(),
  tipPresetsBps: z.array(z.number().int().nonnegative()),
  tipDefaultBps: z.number().int().nonnegative(),
  paymentMethodsEnabled: z.array(z.string()),
  subtotalMinor: z.number().int().nonnegative(),
  discountMinor: z.number().int().nonnegative(),
  serviceChargeMinor: z.number().int().nonnegative(),
  taxMinor: z.number().int().nonnegative(),
  tipMinor: z.number().int().nonnegative(),
  roundingMinor: z.number().int(),
  totalMinor: z.number().int().nonnegative(),
  paidMinor: z.number().int().nonnegative(),
  balanceMinor: z.number().int().nonnegative(),
  status: BillStatusSchema,
  lines: z.array(BillLineViewSchema),
  adjustments: z.array(
    z.object({
      id: UuidSchema,
      kind: z.string(),
      amountMinor: z.number().int().nonnegative(),
      reason: z.string(),
      createdAt: z.iso.datetime({ offset: true }),
    }),
  ),
  payments: z.array(BillPaymentSummarySchema),
  lastCashCapture: z
    .object({
      expectedMinor: z.number().int().nonnegative(),
      receivedMinor: z.number().int().nonnegative(),
      changeMinor: z.number().int().nonnegative(),
      shortPayMinor: z.number().int().nonnegative(),
    })
    .optional(),
});
export type BillView = z.infer<typeof BillViewSchema>;
