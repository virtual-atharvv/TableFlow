import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SetupWizard } from './SetupWizard.js';

afterEach(() => {
  cleanup();
});

describe('SetupWizard first-login venue checklist', () => {
  it('guides owners through missing tables, menu items, and payments and hides when complete', () => {
    const onNavigate = vi.fn();
    const onOpenQrPdfSheet = vi.fn();

    const { rerender } = render(
      <SetupWizard
        role="owner"
        tablesCount={0}
        itemsCount={0}
        paymentMethodsEnabled={[]}
        onNavigate={onNavigate}
        onOpenQrPdfSheet={onOpenQrPdfSheet}
      />,
    );

    expect(screen.getByText(/First-Login Venue Setup \(0\/3 completed\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Configure Tables' }));
    expect(onNavigate).toHaveBeenCalledWith('/floor');

    fireEvent.click(screen.getByRole('button', { name: 'Open Menu Manager' }));
    expect(onNavigate).toHaveBeenCalledWith('/admin');

    rerender(
      <SetupWizard
        role="owner"
        tablesCount={10}
        itemsCount={15}
        paymentMethodsEnabled={['card', 'upi']}
        onNavigate={onNavigate}
        onOpenQrPdfSheet={onOpenQrPdfSheet}
      />,
    );
    expect(screen.queryByLabelText('Venue setup checklist')).toBeNull();
  });

  it('does not render for non-admin floor roles', () => {
    render(
      <SetupWizard
        role="kitchen"
        tablesCount={0}
        itemsCount={0}
        paymentMethodsEnabled={[]}
        onNavigate={() => {}}
        onOpenQrPdfSheet={() => {}}
      />,
    );
    expect(screen.queryByLabelText('Venue setup checklist')).toBeNull();
  });
});
