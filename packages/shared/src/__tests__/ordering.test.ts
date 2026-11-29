import { describe, expect, it } from 'vitest';
import {
  computeLineTaxBreakdown,
  computeUnitPriceWithModifiers,
  computeVariantUnitPrice,
  formatOrderNumber,
  validateModifierSelections,
} from '../ordering.js';

describe('shared ordering helpers', () => {
  it('computes variant and modifier unit pricing accurately', () => {
    expect(computeVariantUnitPrice(34500, null)).toBe(34500);
    expect(
      computeVariantUnitPrice(34500, { priceDeltaMinor: -12000, absolutePriceMinor: null }),
    ).toBe(22500);
    expect(
      computeVariantUnitPrice(34500, { priceDeltaMinor: -12000, absolutePriceMinor: 25000 }),
    ).toBe(25000);
    expect(
      computeVariantUnitPrice(1000, { priceDeltaMinor: -5000, absolutePriceMinor: null }),
    ).toBe(0);

    expect(
      computeUnitPriceWithModifiers(
        34500,
        { priceDeltaMinor: 0, absolutePriceMinor: null },
        [{ priceDeltaMinor: 6000 }, { priceDeltaMinor: -2000 }],
      ),
    ).toBe(38500);
  });

  it('calculates exclusive and inclusive tax breakdowns cleanly', () => {
    expect(computeLineTaxBreakdown(10000, 500, false)).toEqual({
      netMinor: 10000,
      taxMinor: 500,
      grossMinor: 10500,
    });
    expect(computeLineTaxBreakdown(10500, 500, true)).toEqual({
      netMinor: 10000,
      taxMinor: 500,
      grossMinor: 10500,
    });
  });

  it('validates modifier group cardinality and availability', () => {
    const groups = [
      {
        id: 'g1',
        name: 'Spice Level',
        minSelect: 0,
        maxSelect: 1,
        required: true,
        modifiers: [
          { id: 'm1', groupId: 'g1', name: 'Mild', priceDeltaMinor: 0, isAvailable: true },
          { id: 'm2', groupId: 'g1', name: 'Ghost Chilli', priceDeltaMinor: 0, isAvailable: false },
        ],
      },
      {
        id: 'g2',
        name: 'Optional Add-ons',
        minSelect: 0,
        maxSelect: 2,
        required: false,
        modifiers: [
          { id: 'm3', groupId: 'g2', name: 'Extra Dip', priceDeltaMinor: 2500, isAvailable: true },
        ],
      },
    ];

    expect(validateModifierSelections(groups, [], 'item-1', 'Tikka').issues[0]?.code).toBe(
      'missing_required_modifier',
    );
    expect(
      validateModifierSelections(groups, ['m1', 'm2'], 'item-1', 'Tikka').issues.map(
        (i) => i.code,
      ),
    ).toEqual(['modifier_unavailable', 'too_many_modifiers']);
    expect(
      validateModifierSelections(groups, ['unknown'], 'item-1', 'Tikka').issues[0]?.code,
    ).toBe('modifier_unavailable');

    const ok = validateModifierSelections(groups, ['m1'], 'item-1', 'Tikka');
    expect(ok.valid).toBe(true);
    expect(ok.selectedModifiers).toHaveLength(1);
    expect(formatOrderNumber(7)).toBe('#0007');
  });
});
