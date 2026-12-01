import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ItemDetailSheet } from './ItemDetailSheet.js';
import type { PublicMenuItem, PublicModifierGroup } from '../lib/guest-api.js';

afterEach(() => {
  cleanup();
});

describe('ItemDetailSheet modifier/variant validation & submission', () => {
  const sampleItem: PublicMenuItem = {
    id: 'item-1',
    categoryId: 'cat-1',
    name: 'Craft Masala Soda',
    description: 'House citrus fizz with kala namak.',
    sku: null,
    currency: 'INR',
    imageUrl: null,
    basePriceMinor: 15000,
    calories: 90,
    prepTimeS: 180,
    spiceLevel: 1,
    dietary: {
      vegetarian: true,
      vegan: true,
      halal: true,
      kosher: false,
      glutenFree: true,
    },
    badges: [],
    requiresAgeCheck: false,
    isAvailable: true,
    maxPerOrder: 3,
    allergens: [{ code: 'sulphites', level: 'may_contain' }],
    modifierGroupIds: ['grp-single', 'grp-multi'],
    variants: [
      { id: 'v-reg', name: 'Regular', priceDeltaMinor: 0, absolutePriceMinor: null, isDefault: true },
      { id: 'v-lg', name: 'Pitcher', priceDeltaMinor: null, absolutePriceMinor: 32000, isDefault: false },
    ],
  };

  const groups: readonly PublicModifierGroup[] = [
    {
      id: 'grp-single',
      name: 'Base Sweetness',
      required: true,
      minSelect: 1,
      maxSelect: 1,
      modifiers: [
        { id: 'm-std', name: 'Standard', priceDeltaMinor: 0, isDefault: false, isAvailable: true, allergenOverrides: [] },
        { id: 'm-less', name: 'Low Sugar', priceDeltaMinor: 1000, isDefault: false, isAvailable: true, allergenOverrides: [] },
      ],
    },
    {
      id: 'grp-multi',
      name: 'Add-ons',
      required: false,
      minSelect: 1,
      maxSelect: 1,
      modifiers: [
        { id: 'm-mint', name: 'Fresh Mint', priceDeltaMinor: 1500, isDefault: false, isAvailable: true, allergenOverrides: [] },
        { id: 'm-sold', name: 'Basil Seeds', priceDeltaMinor: 0, isDefault: false, isAvailable: false, allergenOverrides: [] },
      ],
    },
  ];

  it('supports variant switching, modifier constraints, quantity stepper, notes, Escape close, and error display', async () => {
    const onClose = vi.fn();
    const onAdd = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('Cart unavailable offline'));

    render(
      <ItemDetailSheet
        item={sampleItem}
        modifierGroups={groups}
        currency="INR"
        locale="en"
        onClose={onClose}
        onAdd={onAdd}
      />,
    );

    expect(screen.getByText(/sulphites \(traces\)/i)).toBeTruthy();
    expect(screen.getByText(/90 kcal/i)).toBeTruthy();

    fireEvent.click(screen.getByLabelText(/Pitcher/i));
    fireEvent.click(screen.getByLabelText(/Low Sugar/i));
    fireEvent.click(screen.getByLabelText(/Fresh Mint/i));

    fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Decrease quantity' }));
    fireEvent.change(screen.getByLabelText('Special instructions'), { target: { value: 'Extra ice' } });

    fireEvent.click(screen.getByRole('button', { name: /Add to cart/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Cart unavailable offline');
    });

    onAdd.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole('button', { name: /Add to cart/i }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('requires explicit confirm dialog for allergen-flagged items and shows 21+ ID check note', async () => {
    const onClose = vi.fn();
    const onAdd = vi.fn(async () => undefined);
    render(
      <ItemDetailSheet
        item={{ ...sampleItem, requiresAgeCheck: true }}
        modifierGroups={groups}
        excludedAllergens={['sulphites']}
        currency="INR"
        locale="en"
        onClose={onClose}
        onAdd={onAdd}
      />,
    );

    expect(screen.getByText(/21\+ \(ID verification required at service\)/i)).toBeTruthy();
    expect(screen.getByText(/Allergen warning: Contains sulphites/i)).toBeTruthy();

    fireEvent.click(screen.getByLabelText(/Fresh Mint/i));
    fireEvent.click(screen.getByRole('button', { name: /Add to cart/i }));
    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Confirm Add Anyway/i }));
    await waitFor(() => {
      expect(onAdd).toHaveBeenCalledTimes(1);
    });
  });
});
