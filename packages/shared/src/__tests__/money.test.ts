import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  allocateLargestRemainder,
  applyRounding,
  assertNonNegativeMinorUnits,
  assertSafeMinorUnits,
  CurrencyCodeSchema,
  formatMinorCurrency,
  getCurrencyExponent,
} from '../money.js';

describe('money utilities', () => {
  it('resolves ISO-4217 exponents accurately', () => {
    expect(getCurrencyExponent('JPY')).toBe(0);
    expect(getCurrencyExponent('inr')).toBe(2);
    expect(getCurrencyExponent('USD')).toBe(2);
    expect(getCurrencyExponent('KWD')).toBe(3);
    expect(getCurrencyExponent('XYZ')).toBe(2);
    expect(CurrencyCodeSchema.parse('inr')).toBe('INR');
    expect(CurrencyCodeSchema.safeParse('12$').success).toBe(false);
  });

  it('validates safe integer minor units', () => {
    expect(assertSafeMinorUnits(0)).toBe(0);
    expect(assertNonNegativeMinorUnits(1500)).toBe(1500);
    expect(() => assertSafeMinorUnits(12.34)).toThrow();
    expect(() => assertSafeMinorUnits(Number.MAX_SAFE_INTEGER + 1)).toThrow();
    expect(() => assertNonNegativeMinorUnits(-1)).toThrow();
  });

  it('formats minor units using Intl.NumberFormat', () => {
    expect(formatMinorCurrency(12500, 'INR', 'en-IN')).toContain('125.00');
    expect(formatMinorCurrency(500, 'JPY', 'ja-JP')).toContain('500');
    expect(formatMinorCurrency(1250, 'KWD', 'en-US')).toContain('1.250');
  });

  it('allocates using deterministic largest-remainder method', () => {
    expect(allocateLargestRemainder(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocateLargestRemainder(100, [0, 0])).toEqual([50, 50]);
    expect(allocateLargestRemainder(101, [2, 3, 5])).toEqual([20, 30, 51]);
    expect(() => allocateLargestRemainder(100, [])).toThrow();
    expect(() => allocateLargestRemainder(100, [-1, 2])).toThrow();
    expect(() => allocateLargestRemainder(100, [Number.POSITIVE_INFINITY])).toThrow();
  });

  it('satisfies exact conservation law across 2000 random allocations', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50_000_000 }),
        fc.array(fc.integer({ min: 0, max: 10_000 }), { minLength: 1, maxLength: 20 }),
        (total, weights) => {
          const shares = allocateLargestRemainder(total, weights);
          expect(shares).toHaveLength(weights.length);
          const sum = shares.reduce((a, b) => a + b, 0);
          expect(sum).toBe(total);
          for (const s of shares) {
            expect(Number.isSafeInteger(s)).toBe(true);
            expect(s).toBeGreaterThanOrEqual(0);
          }
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('applies rounding policies correctly across currencies', () => {
    expect(applyRounding(1234, 'none', 'INR')).toEqual({
      roundedMinor: 1234,
      roundingDeltaMinor: 0,
    });
    expect(applyRounding(1234, 'nearest_5', 'INR')).toEqual({
      roundedMinor: 1250,
      roundingDeltaMinor: 16,
    });
    expect(applyRounding(1234, 'nearest_10', 'INR')).toEqual({
      roundedMinor: 1200,
      roundingDeltaMinor: -34,
    });
    expect(applyRounding(1251, 'nearest_unit', 'INR')).toEqual({
      roundedMinor: 1300,
      roundingDeltaMinor: 49,
    });
    expect(applyRounding(123, 'nearest_5', 'JPY')).toEqual({
      roundedMinor: 125,
      roundingDeltaMinor: 2,
    });
  });
});
