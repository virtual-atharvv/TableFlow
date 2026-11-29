import { z } from 'zod';
import {
  CURRENCY_EXPONENTS,
  formatMinorCurrency as formatMinorCurrencyRaw,
  getCurrencyExponent,
} from './client.js';
import { AppError, ErrorCode } from './errors.js';

export { CURRENCY_EXPONENTS, getCurrencyExponent };

export const CurrencyCodeSchema = z
  .string()
  .length(3)
  .transform((s) => s.toUpperCase())
  .refine((code) => /^[A-Z]{3}$/.test(code), 'Invalid ISO-4217 currency code');

export const RoundingPolicySchema = z.enum(['none', 'nearest_5', 'nearest_10', 'nearest_unit']);
export type RoundingPolicy = z.infer<typeof RoundingPolicySchema>;

export function assertSafeMinorUnits(amountMinor: number, label = 'amountMinor'): number {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new AppError({
      code: ErrorCode.VALIDATION_ERROR,
      httpStatus: 400,
      message: `${label} must be a safe integer in minor units`,
      details: { label, value: String(amountMinor) },
    });
  }
  return amountMinor;
}

export function assertNonNegativeMinorUnits(amountMinor: number, label = 'amountMinor'): number {
  assertSafeMinorUnits(amountMinor, label);
  if (amountMinor < 0) {
    throw new AppError({
      code: ErrorCode.VALIDATION_ERROR,
      httpStatus: 400,
      message: `${label} must be non-negative`,
      details: { label, amountMinor },
    });
  }
  return amountMinor;
}

export function formatMinorCurrency(
  amountMinor: number,
  currency: string,
  locale = 'en-IN',
): string {
  assertSafeMinorUnits(amountMinor);
  return formatMinorCurrencyRaw(amountMinor, currency, locale);
}

/**
 * Deterministic largest-remainder (Hamilton) allocation returning typed item pairings.
 * Guarantees sum(shares) === totalMinor with zero phantom or lost minor units.
 */
export function allocateLargestRemainderEntries<T>(
  totalMinor: number,
  items: readonly T[],
  getWeight: (item: T) => number,
): Array<{ readonly item: T; readonly share: number }> {
  assertNonNegativeMinorUnits(totalMinor, 'totalMinor');
  if (items.length === 0) {
    throw new AppError({
      code: ErrorCode.VALIDATION_ERROR,
      httpStatus: 400,
      message: 'Cannot allocate across empty weights',
    });
  }

  const weights: number[] = [];
  for (const item of items) {
    const w = getWeight(item);
    if (!Number.isFinite(w) || w < 0) {
      throw new AppError({
        code: ErrorCode.VALIDATION_ERROR,
        httpStatus: 400,
        message: 'All allocation weights must be finite non-negative numbers',
      });
    }
    weights.push(w);
  }

  const rawTotalWeight = weights.reduce((acc, w) => acc + w, 0);
  const normalizedWeights = rawTotalWeight === 0 ? items.map(() => 1) : weights;
  const totalWeight = rawTotalWeight === 0 ? items.length : rawTotalWeight;

  const base = items.map((item, index) => {
    const exact = (totalMinor * (normalizedWeights[index] as number)) / totalWeight;
    const floored = Math.floor(exact);
    return { item, index, floored, rem: exact - floored };
  });

  const allocated = base.reduce((acc, e) => acc + e.floored, 0);
  const leftover = totalMinor - allocated;
  const sortedRemainders = [...base].sort((a, b) =>
    b.rem !== a.rem ? b.rem - a.rem : a.index - b.index,
  );
  const bumpIndices = new Set(sortedRemainders.slice(0, leftover).map((r) => r.index));

  return base.map((e) => ({
    item: e.item,
    share: bumpIndices.has(e.index) ? e.floored + 1 : e.floored,
  }));
}

/**
 * Deterministic largest-remainder (Hamilton) allocation.
 * Guarantees sum(shares) === totalMinor with zero phantom or lost minor units.
 */
export function allocateLargestRemainder(totalMinor: number, weights: readonly number[]): number[] {
  return allocateLargestRemainderEntries(totalMinor, weights, (w) => w).map((e) => e.share);
}

/**
 * Applies venue rounding policy and returns { roundedMinor, roundingDeltaMinor }.
 */
export function applyRounding(
  amountMinor: number,
  policy: RoundingPolicy,
  currency = 'INR',
): { roundedMinor: number; roundingDeltaMinor: number } {
  assertNonNegativeMinorUnits(amountMinor, 'amountMinor');
  if (policy === 'none') {
    return { roundedMinor: amountMinor, roundingDeltaMinor: 0 };
  }

  const exponent = getCurrencyExponent(currency);
  const step =
    policy === 'nearest_5'
      ? 5 * 10 ** Math.max(0, exponent - 1)
      : policy === 'nearest_10'
        ? 10 * 10 ** Math.max(0, exponent - 1)
        : 10 ** exponent;

  const effectiveStep = Math.max(1, step);
  const roundedMinor = Math.round(amountMinor / effectiveStep) * effectiveStep;
  return {
    roundedMinor,
    roundingDeltaMinor: roundedMinor - amountMinor,
  };
}
