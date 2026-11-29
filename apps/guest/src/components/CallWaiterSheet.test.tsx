import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CallWaiterSheet } from './CallWaiterSheet.js';

afterEach(() => {
  cleanup();
});

describe('CallWaiterSheet service requests, notes, errors & close', () => {
  it('submits selected help option with note, displays non-Error failure alert, and renders activeStatusMsg', async () => {
    const onClose = vi.fn();
    const onSend = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('Server unreachable'))
      .mockRejectedValueOnce('string-failure')
      .mockResolvedValueOnce(undefined);

    render(
      <CallWaiterSheet
        activeStatusMsg="Server on the way"
        onSend={onSend}
        onClose={onClose}
      />,
    );

    expect(screen.getByRole('status').textContent).toContain('Server on the way');

    fireEvent.click(screen.getByRole('button', { name: 'Extra Cutlery' }));
    fireEvent.change(screen.getByLabelText('Optional note for your server'), {
      target: { value: 'Two forks please' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Notify Server' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Server unreachable');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Notify Server' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Unable to send assistance request');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Notify Server' }));
    await waitFor(() => {
      expect(onSend).toHaveBeenLastCalledWith('cutlery', 'Two forks please');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Close assistance sheet' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
