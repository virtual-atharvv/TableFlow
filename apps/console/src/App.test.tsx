import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import { ConsoleShell, getVisibleNavItems } from './App.js';

afterEach(() => {
  cleanup();
});

describe('ConsoleShell & AdminMenuManager', () => {
  it('filters navigation strictly by RBAC role permissions', () => {
    expect(getVisibleNavItems('kitchen').map((i) => i.path)).toEqual(['/orders', '/kds']);
    expect(getVisibleNavItems('waiter').map((i) => i.path)).toEqual([
      '/floor',
      '/orders',
      '/cashier',
    ]);
    expect(getVisibleNavItems('owner').map((i) => i.path)).toEqual([
      '/floor',
      '/orders',
      '/cashier',
      '/kds',
      '/admin',
    ]);
  });

  it('renders accessible landmark navigation with zero axe violations', async () => {
    const { container } = render(<ConsoleShell role="manager" activePath="/orders" />);
    expect(screen.getByRole('navigation', { name: 'Console navigation' })).toBeTruthy();
    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it('supports Admin 86 toggle, guest preview, and creating new dishes cleanly', async () => {
    const { container } = render(
      <ConsoleShell
        role="manager"
        activePath="/admin"
        initialCategories={[{ id: 'cat-1', name: 'Starters' }]}
        initialItems={[
          {
            id: 'item-1',
            category_id: 'cat-1',
            sku: 'ST-01',
            base_price_minor: 34500,
            currency: 'INR',
            spice_level: 2,
            is_vegetarian: true,
            is_available: true,
            translations: [
              { locale: 'en', name: 'Paneer Tikka', description: 'Charcoal cottage cheese' },
            ],
            allergens: [{ allergenCode: 'milk', level: 'contains' }],
          },
        ]}
      />,
    );

    const toggleBtn = screen.getByRole('button', { name: /86 \(Mark Out of Stock\)/i });
    fireEvent.click(toggleBtn);
    expect(screen.getByRole('button', { name: /Restore Available/i })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Preview as Guest/i }));
    expect(screen.getByText('Charcoal cottage cheese')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Dish name (English)'), {
      target: { value: 'Crispy Bhindi' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add Dish' }));
    expect(screen.getByText('Crispy Bhindi')).toBeTruthy();

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });
});
