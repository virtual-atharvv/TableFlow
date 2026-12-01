import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { calculateBill, calculateBillSplitAmount, computeRoundUpTipMinor } from '../bill.js';
import type { RoundingPolicy } from '../money.js';

describe('pure bill calculation and split engine', () => {
  it('computes mixed inclusive/exclusive taxes, discounts, service charge, rounding, and splits accurately', () => {
    const bill = calculateBill({
      currency: 'INR',
      roundingPolicy: 'nearest_unit',
      serviceChargeBps: 500,
      items: [
        {
          id: 'l1',
          lineTotalMinor: 34500,
          taxRateBps: 500,
          taxInclusive: false,
          claimedByParticipantId: 'p1',
        },
        {
          id: 'l2',
          lineTotalMinor: 10500,
          taxRateBps: 500,
          taxInclusive: true,
          claimedByParticipantId: 'p2',
        },
      ],
      adjustments: [{ amountMinor: 4500 }],
      tipMinor: 2000,
      paidMinor: 10000,
    });

    // Identity check: (subtotal - discount) + tax + serviceCharge + rounding + tip === total
    expect(
      bill.subtotalMinor -
        bill.discountMinor +
        bill.taxMinor +
        bill.serviceChargeMinor +
        bill.roundingMinor +
        bill.tipMinor,
    ).toBe(bill.totalMinor);
    expect(bill.balanceMinor).toBe(bill.totalMinor - 10000);

    // Split modes
    expect(calculateBillSplitAmount(bill, { mode: 'pay_all' }).amountMinor).toBe(bill.balanceMinor);

    const eq3 = calculateBillSplitAmount(bill, { mode: 'equal', ways: 3 });
    expect(eq3.equalShares?.reduce((a, b) => a + b, 0)).toBe(bill.balanceMinor);

    const byItem = calculateBillSplitAmount(bill, { mode: 'by_item', lineIds: ['l1'] });
    expect(byItem.amountMinor).toBeGreaterThan(0);

    const payForOthers = calculateBillSplitAmount(bill, {
      mode: 'pay_for_others',
      targetParticipantIds: ['p2'],
    });
    expect(payForOthers.amountMinor).toBeGreaterThan(0);

    expect(
      calculateBillSplitAmount(bill, { mode: 'custom', amountMinor: 5000 }).amountMinor,
    ).toBe(5000);

    // Validation & edge errors
    expect(() => calculateBillSplitAmount(bill, { mode: 'equal', ways: 1 })).toThrow();
    expect(() => calculateBillSplitAmount(bill, { mode: 'by_item', lineIds: [] })).toThrow();
    expect(() =>
      calculateBillSplitAmount(bill, { mode: 'pay_for_others', targetParticipantIds: ['p999'] }),
    ).toThrow();
    expect(() =>
      calculateBillSplitAmount(bill, { mode: 'custom', amountMinor: bill.balanceMinor + 1 }),
    ).toThrow();
    expect(() => calculateBillSplitAmount(bill, { mode: 'custom', amountMinor: 0 })).toThrow();

    const noDiscountZeroService = calculateBill({
      currency: 'USD',
      roundingPolicy: 'none',
      serviceChargeBps: 0,
      items: [{ id: 'l1', lineTotalMinor: 2500, taxRateBps: 800, taxInclusive: false }],
    });
    expect(noDiscountZeroService.totalMinor).toBe(2700);
    // by_item split when extras === 0 hits zero-extras branch
    expect(calculateBillSplitAmount(noDiscountZeroService, { mode: 'by_item', lineIds: ['l1'] }).amountMinor).toBe(
      2700,
    );

    const paidBill = calculateBill({
      currency: 'INR',
      roundingPolicy: 'none',
      serviceChargeBps: 0,
      items: [{ id: 'l1', lineTotalMinor: 1000, taxRateBps: 0, taxInclusive: false }],
      paidMinor: 1000,
    });
    expect(() => calculateBillSplitAmount(paidBill, { mode: 'pay_all' })).toThrow();
  });

  it('maintains accounting identity and zero-drift equal splits across 10,000 golden fuzz inputs', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<'INR' | 'USD' | 'JPY' | 'KWD'>('INR', 'USD', 'JPY', 'KWD'),
        fc.constantFrom<RoundingPolicy>('none', 'nearest_5', 'nearest_10', 'nearest_unit'),
        fc.integer({ min: 0, max: 1500 }),
        fc.array(
          fc.record({
            lineTotalMinor: fc.integer({ min: 0, max: 500_000 }),
            taxRateBps: fc.constantFrom(0, 500, 1200, 1800),
            taxInclusive: fc.boolean(),
          }),
          { minLength: 1, maxLength: 12 },
        ),
        fc.integer({ min: 0, max: 50_000 }),
        fc.integer({ min: 0, max: 20_000 }),
        fc.integer({ min: 2, max: 10 }),
        (currency, roundingPolicy, serviceChargeBps, rawItems, discountMinor, tipMinor, ways) => {
          const items = rawItems.map((r, idx) => ({ id: `i${idx}`, ...r }));
          const bill = calculateBill({
            currency,
            roundingPolicy,
            serviceChargeBps,
            items,
            adjustments: discountMinor > 0 ? [{ amountMinor: discountMinor }] : [],
            tipMinor,
          });

          expect(
            bill.subtotalMinor -
              bill.discountMinor +
              bill.taxMinor +
              bill.serviceChargeMinor +
              bill.roundingMinor +
              bill.tipMinor,
          ).toBe(bill.totalMinor);

          if (bill.balanceMinor > 0) {
            const eq = calculateBillSplitAmount(bill, { mode: 'equal', ways });
            expect(eq.equalShares?.reduce((a, b) => a + b, 0)).toBe(bill.balanceMinor);
          }
        },
      ),
      { numRuns: 10000 },
    );
  });

  it('enforces custom split minimum/dust guard and computes round-up tips accurately', () => {
    const bill = calculateBill({
      currency: 'INR',
      roundingPolicy: 'none',
      serviceChargeBps: 0,
      items: [{ id: 'l1', lineTotalMinor: 1000, taxRateBps: 0, taxInclusive: false }],
    });
    expect(() => calculateBillSplitAmount(bill, { mode: 'custom', amountMinor: 50 })).toThrow(/between 100/);
    expect(() => calculateBillSplitAmount(bill, { mode: 'custom', amountMinor: 950 })).toThrow(/dust/);
    expect(calculateBillSplitAmount(bill, { mode: 'custom', amountMinor: 500 }).amountMinor).toBe(500);

    expect(computeRoundUpTipMinor(4520, 0, 1000)).toBe(480);
    expect(computeRoundUpTipMinor(5000, 0, 1000)).toBe(0);
    expect(computeRoundUpTipMinor(4520, 200, 1000)).toBe(480);
  });
});
