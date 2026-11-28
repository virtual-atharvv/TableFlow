import { z } from 'zod';
import { AppError, ErrorCode } from './errors.js';

export const CURRENCY_EXPONENTS: Readonly<Record<string, number>> = {
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  AED: 2,
  AUD: 2,
  CAD: 2,
  CHF: 2,
  CNY: 2,
  EUR: 2,
  GBP: 2,
  HKD: 2,
  IDR: 2,
  INR: 2,
  MYR: 2,
  NZD: 2,
  PHP: 2,
  QAR: 2,
  SAR: 2,
  SGD: 2,
  THB: 2,
  TRY: 2,
  TWD: 2,
  USD: 2,
  ZAR: 2,
};

export const CurrencyCodeSchema = z
  .string()
  .length(3)
  .transform((s) => s.toUpperCase())
  .refine((code) => /^[A-Z]{3}$/.test(code), 'Invalid ISO-4217 currency code');

export const RoundingPolicySchema = z.enum(['none', 'nearest_5', 'nearest_10', 'nearest_unit']);
export type RoundingPolicy = z.infer<typeof RoundingPolicySchema>;

export function getCurrencyExponent(currency: string): number {
  const upper = currency.toUpperCase();
  const exp = CURRENCY_EXPONENTS[upper];
  return exp !== undefined ? exp : 2;
}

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
  const code = currency.toUpperCase();
  const exponent = getCurrencyExponent(code);
  const major = amountMinor / 10 ** exponent;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: code,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  }).format(major);
}

/**
 * Deterministic largest-remainder (Hamilton) allocation.
 * Guarantees sum(shares) === totalMinor with zero phantom or lost minor units.
 */
export function allocateLargestRemainder(totalMinor: number, weights: readonly number[]): number[] {
  assertNonNegativeMinorUnits(totalMinor, 'totalMinor');
  if (weights.length === 0) {
    throw new AppError({
      code: ErrorCode.VALIDATION_ERROR,
      httpStatus: 400,
      message: 'Cannot allocate across empty weights',
    });
  }

  for (let i = 0; i < weights.length; i += 1) {
    const w = weights[i];
    if (w === undefined || !Number.isFinite(w) || w < 0) {
      throw new AppError({
        code: ErrorCode.VALIDATION_ERROR,
        httpStatus: 400,
        message: 'All allocation weights must be finite non-negative numbers',
      });
    }
  }

  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  if (totalWeight === 0) {
    return allocateLargestRemainder(
      totalMinor,
      weights.map(() => 1),
    );
  }

  const shares = new Array<number>(weights.length).fill(0);
  const remainders: Array<{ index: number; rem: number }> = [];
  let allocated = 0;

  for (let i = 0; i < weights.length; i += 1) {
    const weight = weights[i] ?? 0;
    const exact = (totalMinor * weight) / totalWeight;
    const floored = Math.floor(exact);
    shares[i] = floored;
    allocated += floored;
    remainders.push({ index: i, rem: exact - floored });
  }

  const leftover = totalMinor - allocated;
  remainders.sort((a, b) => {
    if (b.rem !== a.rem) {
      return b.rem - a.rem;
    }
    return a.index - b.index;
  });

  for (let i = 0; i < leftover; i += 1) {
    const entry = remainders[i];
    if (entry !== undefined) {
      shares[entry.index] = (shares[entry.index] ?? 0) + 1;
    }
  }

  return shares;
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
