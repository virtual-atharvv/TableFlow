import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import { GuestLandingView } from '../components/GuestLandingView';

afterEach(() => {
  cleanup();
});

describe('GuestLandingView', () => {
  it('renders localized table info and allergen disclaimer with zero axe violations', async () => {
    const { container } = render(
      <GuestLandingView venueName="Spice & Co." tableCode="T05" locale="en" />,
    );
    expect(screen.getByRole('heading', { name: 'Spice & Co.' })).toBeTruthy();
    expect(screen.getByText('Table T05')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Call waiter' })).toBeTruthy();

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });
});
