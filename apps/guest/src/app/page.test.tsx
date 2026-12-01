import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import HomePage from './page';
import GuestPrivacyPage from './privacy/page';
import { GET as readyzGet } from './readyz/route';
import { inferVenueSlugFromHost } from '../lib/table-page-ssr';
import { GuestLandingView } from '../components/GuestLandingView';

afterEach(() => {
  cleanup();
});

describe('GuestLandingView & HomePage', () => {
  it('renders HomePage wrapper cleanly', () => {
    render(<HomePage />);
    expect(screen.getByRole('button', { name: 'Call waiter' })).toBeTruthy();
  });

  it('renders localized table info, RTL direction for Arabic, and zero axe violations', async () => {
    const { container, rerender } = render(
      <GuestLandingView venueName="Spice & Co." tableCode="T05" locale="en" />,
    );
    expect(screen.getByRole('heading', { name: 'Spice & Co.' })).toBeTruthy();
    expect(screen.getByText('Table T05')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Call waiter' })).toBeTruthy();

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);

    rerender(<GuestLandingView venueName="Spice & Co." tableCode="T05" locale="ar" />);
    const main = container.querySelector('[dir="rtl"]');
    expect(main).toBeTruthy();

    expect(inferVenueSlugFromHost('spiceco.tableflow.com', 'tableflow.com')).toBe('spiceco');
    expect(inferVenueSlugFromHost('menu.tableflow.com', 'tableflow.com')).toBeNull();
    expect(inferVenueSlugFromHost('localhost:3000', 'localhost')).toBeNull();
    expect(readyzGet().status).toBe(200);
  });

  it('renders /privacy legal notice and GDPR instructions with zero axe violations', async () => {
    const { container } = render(<GuestPrivacyPage />);
    expect(screen.getByRole('heading', { name: /Privacy Notice/i })).toBeTruthy();
    expect(screen.getByText(/\/v1\/guest\/privacy\/export/)).toBeTruthy();
    expect(screen.getByText(/\/v1\/guest\/privacy\/erase/)).toBeTruthy();
    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });
});
