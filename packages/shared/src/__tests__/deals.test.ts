import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { evaluateCartDeals, type EvaluableDeal } from '../deals.js';

describe('Deals engine (evaluateCartDeals)', () => {
  const sampleItems = [
    {
      itemId: 'item-paneer',
      name: 'Smoked Paneer Tikka',
      categoryName: 'Starters',
      unitPriceMinor: 34500,
      qty: 1,
    },
    {
      itemId: 'item-curry',
      name: 'Dal Makhani',
      categoryName: 'Mains',
      unitPriceMinor: 39500,
      qty: 1,
    },
    {
      itemId: 'item-naan',
      name: 'Garlic Naan',
      categoryName: 'Breads',
      unitPriceMinor: 9500,
      qty: 2,
    },
    {
      itemId: 'item-chai',
      name: 'Masala Chai',
      categoryName: 'Beverages',
      unitPriceMinor: 9500,
      qty: 2,
    },
  ];

  const happyHourDeal: EvaluableDeal = {
    id: 'deal-hh',
    name: 'Happy Hour 20% Off Beverages',
    type: 'happy_hour_price',
    rule: { category: 'Beverages', percentOff: 20 },
    schedule: { windows: [{ days: [0, 1, 2, 3, 4, 5, 6], start: '16:00', end: '19:00' }] },
    stackable: false,
    priority: 2,
  };

  const bogoStarters: EvaluableDeal = {
    id: 'deal-bogo',
    name: 'BOGO Chai',
    type: 'bogo',
    rule: { buyQty: 1, getQty: 1, category: 'Beverages', discountBps: 10000 },
    schedule: { always: true },
    stackable: true,
    priority: 1,
  };

  const lunchCombo: EvaluableDeal = {
    id: 'deal-combo',
    name: 'Hazratganj Lunch Combo',
    type: 'bundle_fixed_price',
    rule: { categories: ['Mains', 'Breads'], fixedPriceMinor: 42000 },
    schedule: { windows: [{ days: [1, 2, 3, 4, 5], start: '12:00', end: '15:30' }] },
    stackable: true,
    priority: 3,
  };

  it('activates schedule-aware happy hour in Asia/Kolkata and ignores outside hours', () => {
    // 17:00 IST on Sat 2026-11-28 is 11:30Z
    const hhRes = evaluateCartDeals([happyHourDeal], sampleItems, {
      atUtc: new Date('2026-11-28T11:30:00.000Z'),
      venueTimeZone: 'Asia/Kolkata',
    });
    expect(hhRes.totalDiscountMinor).toBe(3800); // 20% of (9500*2)
    expect(hhRes.appliedDeals[0]?.dealId).toBe('deal-hh');

    // 20:30 IST is 15:00Z -> outside happy hour
    const offRes = evaluateCartDeals([happyHourDeal], sampleItems, {
      atUtc: new Date('2026-11-28T15:00:00.000Z'),
      venueTimeZone: 'Asia/Kolkata',
    });
    expect(offRes.totalDiscountMinor).toBe(0);
    expect(offRes.appliedDeals).toEqual([]);
  });

  it('evaluates bundles, BOGO, fixed amount, threshold free gift, and stacking priority', () => {
    // Friday 13:00 IST = 2026-11-27T07:30:00.000Z -> lunchCombo (priority 3 stackable) + bogo (priority 1 stackable)
    const thresholdDeal: EvaluableDeal = {
      id: 'deal-thresh',
      name: 'Free Dessert Over 1000',
      type: 'free_item_threshold',
      rule: { thresholdMinor: 100000, giftValueMinor: 5000 },
      stackable: true,
      priority: 1,
    };
    const res = evaluateCartDeals([lunchCombo, bogoStarters, thresholdDeal], sampleItems, {
      atUtc: new Date('2026-11-27T07:30:00.000Z'),
      venueTimeZone: 'Asia/Kolkata',
    });
    // Mains (39500) + Breads (9500) = 49000 -> combo 42000 -> saves 7000
    // BOGO Chai: 1 free chai = 9500
    // Threshold >= 100000 (total 112000) -> 5000
    expect(res.originalSubtotalMinor).toBe(112000);
    expect(res.totalDiscountMinor).toBe(7000 + 9500 + 5000);
    expect(res.finalSubtotalMinor).toBe(112000 - (7000 + 9500 + 5000));
  });

  it('respects deletedAt and activeFrom/activeTo date bounds and non-stackable exclusive deals', () => {
    const expired: EvaluableDeal = {
      id: 'deal-exp',
      name: 'Expired 10%',
      type: 'percent',
      rule: { percentOff: 10 },
      stackable: false,
      priority: 10,
      activeTo: '2026-01-01T00:00:00.000Z',
    };
    const deleted: EvaluableDeal = {
      id: 'deal-del',
      name: 'Deleted 50%',
      type: 'percent',
      rule: { percentOff: 50 },
      stackable: false,
      priority: 10,
      deletedAt: '2026-11-01T00:00:00.000Z',
    };
    const flatOff: EvaluableDeal = {
      id: 'deal-flat',
      name: '₹150 Off Exclusive',
      type: 'amount',
      rule: { amountOffMinor: 15000, minSubtotalMinor: 50000 },
      stackable: false,
      priority: 5,
    };

    const res = evaluateCartDeals([expired, deleted, flatOff, bogoStarters], sampleItems, {
      atUtc: new Date('2026-11-28T12:00:00.000Z'),
      venueTimeZone: 'Asia/Kolkata',
    });
    expect(res.appliedDeals).toHaveLength(1);
    expect(res.appliedDeals[0]?.dealId).toBe('deal-flat');
    expect(res.totalDiscountMinor).toBe(15000);
  });

  it('satisfies discount bounds and determinism across 500 random carts & deal configs (fast-check)', () => {
    const dealTypeArb = fc.constantFrom<EvaluableDeal['type']>(
      'percent',
      'amount',
      'bogo',
      'free_item_threshold',
    );
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            itemId: fc.constantFrom('a', 'b', 'c'),
            name: fc.constant('Item'),
            categoryName: fc.constantFrom('Starters', 'Beverages', 'Mains'),
            unitPriceMinor: fc.integer({ min: 100, max: 100000 }),
            qty: fc.integer({ min: 1, max: 10 }),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        fc.array(
          fc.record({
            id: fc.uuid(),
            name: fc.constant('Promo'),
            type: dealTypeArb,
            stackable: fc.boolean(),
            priority: fc.integer({ min: 0, max: 10 }),
            pct: fc.integer({ min: 0, max: 120 }),
            amt: fc.integer({ min: 0, max: 500000 }),
          }),
          { minLength: 0, maxLength: 5 },
        ),
        (items, rawDeals) => {
          const deals: EvaluableDeal[] = rawDeals.map((d) => ({
            id: d.id,
            name: d.name,
            type: d.type,
            stackable: d.stackable,
            priority: d.priority,
            rule: {
              percentOff: d.pct,
              amountOffMinor: d.amt,
              buyQty: 1,
              getQty: 1,
              thresholdMinor: d.amt,
              giftValueMinor: 5000,
            },
          }));
          const r1 = evaluateCartDeals(deals, items, {
            atUtc: new Date('2026-11-28T12:00:00.000Z'),
            venueTimeZone: 'Asia/Kolkata',
          });
          const r2 = evaluateCartDeals(deals, items, {
            atUtc: new Date('2026-11-28T12:00:00.000Z'),
            venueTimeZone: 'Asia/Kolkata',
          });
          expect(r1).toEqual(r2);
          expect(r1.totalDiscountMinor).toBeGreaterThanOrEqual(0);
          expect(r1.totalDiscountMinor).toBeLessThanOrEqual(r1.originalSubtotalMinor);
          expect(r1.finalSubtotalMinor).toBe(r1.originalSubtotalMinor - r1.totalDiscountMinor);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('covers eligibility filters, empty/missing/explicit-discount bundles, date bounds, and non-stackable breakouts', () => {
    const at = new Date('2026-11-28T11:30:00.000Z');
    const itemFilteredDeal: EvaluableDeal = {
      id: 'deal-item-filter',
      name: 'Item ID + Categories Filter',
      type: 'percent',
      rule: { itemIds: ['item-paneer'], categories: ['Breads'], discountBps: 1550 },
      stackable: true,
      priority: 5,
    };
    const explicitBundleDeal: EvaluableDeal = {
      id: 'deal-explicit-bundle',
      name: 'Explicit Bundle Discount',
      type: 'bundle',
      rule: { requiredItemIds: ['item-curry', 'item-naan'], discountMinor: 5000 },
      stackable: false,
      priority: 4,
    };
    const emptyBundleDeal: EvaluableDeal = {
      id: 'deal-empty-bundle',
      name: 'Empty Bundle',
      type: 'bundle',
      rule: {},
      stackable: true,
      priority: 3,
    };
    const missingBundleDeal: EvaluableDeal = {
      id: 'deal-missing-bundle',
      name: 'Missing Item Bundle',
      type: 'bundle',
      rule: { requiredItemIds: ['nonexistent-item'], fixedPriceMinor: 10000 },
      stackable: true,
      priority: 3,
    };
    const deletedOrExpiredDeals: EvaluableDeal[] = [
      { ...explicitBundleDeal, id: 'd-del', deletedAt: new Date('2026-11-28T00:00:00.000Z') },
      { ...explicitBundleDeal, id: 'd-future', activeFrom: '2026-12-01T00:00:00.000Z' },
      { ...explicitBundleDeal, id: 'd-past', activeTo: new Date('2026-11-01T00:00:00.000Z') },
      { ...explicitBundleDeal, id: 'd-zero-pct', type: 'percent', rule: { percentOff: 0 } },
    ];

    const res = evaluateCartDeals(
      [...deletedOrExpiredDeals, emptyBundleDeal, missingBundleDeal, itemFilteredDeal, explicitBundleDeal],
      sampleItems,
      { atUtc: at, venueTimeZone: 'Asia/Kolkata' },
    );
    // Stackable priority-5 deal applies; non-stackable priority-4 is skipped because appliedDeals.length > 0
    expect(res.appliedDeals.map((d) => d.dealId)).toEqual(['deal-item-filter']);
    expect(res.appliedDeals[0]?.reason).toContain('15.5%');

    // Explicit bundle when alone applies without fixedPriceMinor
    const bundleRes = evaluateCartDeals([explicitBundleDeal], sampleItems, {
      atUtc: at,
      venueTimeZone: 'Asia/Kolkata',
    });
    expect(bundleRes.totalDiscountMinor).toBe(5000);
    expect(bundleRes.appliedDeals[0]?.reason).toContain('1x bundle');

    // Empty cart returns zero immediately
    const emptyRes = evaluateCartDeals([explicitBundleDeal], [], {
      atUtc: at,
      venueTimeZone: 'Asia/Kolkata',
    });
    expect(emptyRes.originalSubtotalMinor).toBe(0);
    expect(emptyRes.appliedDeals).toEqual([]);
  });
});
