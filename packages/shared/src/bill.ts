import { AppError, ErrorCode } from './errors.js';
import {
  allocateLargestRemainder,
  allocateLargestRemainderEntries,
  applyRounding,
  assertNonNegativeMinorUnits,
  type RoundingPolicy,
} from './money.js';
import { computeLineTaxBreakdown } from './ordering.js';

export interface BillableLineInput {
  readonly id: string;
  readonly lineTotalMinor: number;
  readonly taxRateBps: number;
  readonly taxInclusive: boolean;
  readonly claimedByParticipantId?: string | null | undefined;
}

export interface BillAdjustmentInput {
  readonly amountMinor: number;
}

export interface CalculateBillInput {
  readonly currency: string;
  readonly roundingPolicy: RoundingPolicy;
  readonly serviceChargeBps: number;
  readonly items: readonly BillableLineInput[];
  readonly adjustments?: readonly BillAdjustmentInput[] | undefined;
  readonly tipMinor?: number | undefined;
  readonly paidMinor?: number | undefined;
}

export interface ComputedBillLine {
  readonly id: string;
  readonly netMinor: number;
  readonly discountMinor: number;
  readonly taxMinor: number;
  readonly grossMinor: number;
  readonly claimedByParticipantId: string | null;
}

export interface CalculateBillResult {
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  readonly serviceChargeMinor: number;
  readonly taxMinor: number;
  readonly tipMinor: number;
  readonly roundingMinor: number;
  readonly totalMinor: number;
  readonly paidMinor: number;
  readonly balanceMinor: number;
  readonly lines: readonly ComputedBillLine[];
}

export function calculateBill(input: CalculateBillInput): CalculateBillResult {
  assertNonNegativeMinorUnits(input.serviceChargeBps, 'serviceChargeBps');
  const tipMinor = assertNonNegativeMinorUnits(input.tipMinor ?? 0, 'tipMinor');
  const paidMinor = assertNonNegativeMinorUnits(input.paidMinor ?? 0, 'paidMinor');

  const rawLines = input.items.map((item) => {
    const qtyGross = assertNonNegativeMinorUnits(item.lineTotalMinor, 'lineTotalMinor');
    const b = computeLineTaxBreakdown(qtyGross, item.taxRateBps, item.taxInclusive);
    return {
      id: item.id,
      netMinor: b.netMinor,
      taxRateBps: Math.max(0, item.taxRateBps),
      rawTaxMinor: b.taxMinor,
      claimedByParticipantId: item.claimedByParticipantId ?? null,
    };
  });

  const subtotalMinor = rawLines.reduce((sum, l) => sum + l.netMinor, 0);
  const requestedDiscount = (input.adjustments ?? []).reduce(
    (sum, a) => sum + assertNonNegativeMinorUnits(a.amountMinor, 'adjustment.amountMinor'),
    0,
  );
  const discountMinor = Math.min(subtotalMinor, requestedDiscount);

  const weightedLines =
    discountMinor > 0 && rawLines.length > 0
      ? allocateLargestRemainderEntries(discountMinor, rawLines, (l) => l.netMinor)
      : rawLines.map((item) => ({ item, share: 0 }));

  let taxMinor = 0;
  const computedLines: ComputedBillLine[] = weightedLines.map(({ item: l, share: lineDisc }) => {
    const adjNet = Math.max(0, l.netMinor - lineDisc);
    const lineTax =
      discountMinor === 0
        ? l.rawTaxMinor
        : Math.round((adjNet * l.taxRateBps) / 10000);
    taxMinor += lineTax;
    return {
      id: l.id,
      netMinor: l.netMinor,
      discountMinor: lineDisc,
      taxMinor: lineTax,
      grossMinor: adjNet + lineTax,
      claimedByParticipantId: l.claimedByParticipantId,
    };
  });

  const netAfterDiscountMinor = subtotalMinor - discountMinor;
  const serviceChargeMinor = Math.round((netAfterDiscountMinor * input.serviceChargeBps) / 10000);
  const preRoundingExclTip = netAfterDiscountMinor + taxMinor + serviceChargeMinor;
  const { roundedMinor, roundingDeltaMinor } = applyRounding(
    preRoundingExclTip,
    input.roundingPolicy,
    input.currency,
  );

  const totalMinor = Math.max(0, roundedMinor + tipMinor);
  const balanceMinor = Math.max(0, totalMinor - paidMinor);

  return {
    subtotalMinor,
    discountMinor,
    serviceChargeMinor,
    taxMinor,
    tipMinor,
    roundingMinor: roundingDeltaMinor,
    totalMinor,
    paidMinor,
    balanceMinor,
    lines: computedLines,
  };
}

export type SplitCalculationInput =
  | { readonly mode: 'pay_all' }
  | { readonly mode: 'equal'; readonly ways: number }
  | { readonly mode: 'by_item'; readonly lineIds: readonly string[] }
  | { readonly mode: 'pay_for_others'; readonly targetParticipantIds: readonly string[] }
  | { readonly mode: 'custom'; readonly amountMinor: number };

export function calculateBillSplitAmount(
  bill: CalculateBillResult,
  split: SplitCalculationInput,
): { readonly amountMinor: number; readonly equalShares?: readonly number[] | undefined } {
  if (bill.balanceMinor <= 0) {
    throw new AppError({
      code: ErrorCode.CONFLICT_STATE_TRANSITION,
      httpStatus: 409,
      message: 'Bill is already paid in full',
    });
  }

  switch (split.mode) {
    case 'pay_all':
      return { amountMinor: bill.balanceMinor };

    case 'equal': {
      if (!Number.isInteger(split.ways) || split.ways < 2 || split.ways > 20) {
        throw new AppError({
          code: ErrorCode.VALIDATION_ERROR,
          httpStatus: 400,
          message: 'Split ways must be between 2 and 20',
        });
      }
      const equalShares = allocateLargestRemainder(
        bill.balanceMinor,
        Array.from({ length: split.ways }, () => 1),
      );
      const firstShare = equalShares.reduce((first, val, idx) => (idx === 0 ? val : first), 0);
      return { amountMinor: firstShare, equalShares };
    }

    case 'by_item': {
      const selected = bill.lines.filter((l) => split.lineIds.includes(l.id));
      if (selected.length === 0) {
        throw new AppError({
          code: ErrorCode.VALIDATION_ERROR,
          httpStatus: 400,
          message: 'Select at least one item to pay',
        });
      }
      const itemsGross = selected.reduce((sum, l) => sum + l.grossMinor, 0);
      const totalItemsGross = bill.lines.reduce((sum, l) => sum + l.grossMinor, 0);
      const extras = bill.serviceChargeMinor + bill.roundingMinor;
      const proportionalExtras =
        extras !== 0 && totalItemsGross > 0
          ? Math.round((extras * itemsGross) / totalItemsGross)
          : 0;
      const due = Math.min(bill.balanceMinor, Math.max(1, itemsGross + proportionalExtras));
      return { amountMinor: due };
    }

    case 'pay_for_others': {
      const claimed = bill.lines.filter(
        (l) =>
          l.claimedByParticipantId !== null &&
          split.targetParticipantIds.includes(l.claimedByParticipantId),
      );
      if (claimed.length === 0) {
        throw new AppError({
          code: ErrorCode.VALIDATION_ERROR,
          httpStatus: 400,
          message: 'Selected guests have no claimed items',
        });
      }
      return calculateBillSplitAmount(bill, {
        mode: 'by_item',
        lineIds: claimed.map((l) => l.id),
      });
    }

    case 'custom': {
      assertNonNegativeMinorUnits(split.amountMinor, 'customAmountMinor');
      const minCustomMinor = Math.min(100, bill.balanceMinor);
      if (split.amountMinor < minCustomMinor || split.amountMinor > bill.balanceMinor) {
        throw new AppError({
          code: ErrorCode.VALIDATION_ERROR,
          httpStatus: 400,
          message: `Custom amount must be between ${minCustomMinor} and remaining balance (${bill.balanceMinor})`,
        });
      }
      const remainingAfter = bill.balanceMinor - split.amountMinor;
      if (remainingAfter > 0 && remainingAfter < 100 && bill.balanceMinor > 100) {
        throw new AppError({
          code: ErrorCode.VALIDATION_ERROR,
          httpStatus: 400,
          message: `Custom split would leave sub-unit dust (${remainingAfter}); pay the full remaining balance or adjust amount`,
        });
      }
      return { amountMinor: split.amountMinor };
    }
  }
}

export { computeRoundUpTipMinor } from './client.js';
