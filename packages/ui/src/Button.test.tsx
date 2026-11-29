import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button, designTokens } from './index.js';

afterEach(() => {
  cleanup();
});

describe('Button & DesignTokens', () => {
  it('exposes consistent design tokens', () => {
    expect(designTokens.spacing[4]).toBe('16px');
    expect(designTokens.typeScale.base).toBe('1rem');
    expect(designTokens.radii.md).toBe('10px');
    expect(designTokens.zIndex.toast).toBe(60);
    expect(designTokens.motionMs.fast).toBe(150);
  });

  it('renders accessible touch-friendly button variants with zero axe violations', async () => {
    const onClick = vi.fn();
    const { container } = render(
      <>
        <Button variant="primary" onClick={onClick}>
          Confirm Order
        </Button>
        <Button variant="secondary">Back</Button>
        <Button variant="danger">Void</Button>
      </>,
    );
    const btn = screen.getByRole('button', { name: 'Confirm Order' });
    expect(btn).toBeTruthy();
    expect(btn.getAttribute('type')).toBe('button');
    (btn as HTMLButtonElement).click();
    expect(onClick).toHaveBeenCalledTimes(1);

    expect(screen.getByRole('button', { name: 'Back' }).style.color).toContain('text');
    expect(screen.getByRole('button', { name: 'Void' }).style.backgroundColor).toContain('danger');

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it('sets aria-busy and disables interaction while loading or disabled', () => {
    const { rerender } = render(<Button loading>Submit</Button>);
    const btn = screen.getByRole('button');
    expect(btn.getAttribute('aria-busy')).toBe('true');
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    expect(btn.textContent).toBe('Processing…');

    rerender(
      <Button disabled type="submit">
        Locked
      </Button>,
    );
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button').getAttribute('type')).toBe('submit');
  });
});
