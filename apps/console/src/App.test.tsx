import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import { ConsoleShell, getVisibleNavItems } from './App.js';

afterEach(() => {
  cleanup();
});

describe('ConsoleShell', () => {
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
});
