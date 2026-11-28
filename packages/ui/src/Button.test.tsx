import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import { Button } from './Button.js';

afterEach(() => {
  cleanup();
});

describe('Button', () => {
  it('renders accessible touch-friendly button with zero axe violations', async () => {
    const { container } = render(<Button variant="primary">Confirm Order</Button>);
    const btn = screen.getByRole('button', { name: 'Confirm Order' });
    expect(btn).toBeTruthy();
    expect(btn.getAttribute('type')).toBe('button');

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it('sets aria-busy and disables interaction while loading', () => {
    render(<Button loading>Submit</Button>);
    const btn = screen.getByRole('button');
    expect(btn.getAttribute('aria-busy')).toBe('true');
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });
});
