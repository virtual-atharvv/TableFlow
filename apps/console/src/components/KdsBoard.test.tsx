import { act, cleanup, render, screen } from '@testing-library/react';
import { DEFAULT_KDS_THRESHOLDS, type KdsTicketView } from '@tableflow/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KdsBoard } from './KdsBoard.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('KdsBoard timer thresholds and allergy alerts', () => {
  it('transitions across warn, urgent, and overdue states on interval ticks and renders allergy banner', () => {
    vi.useFakeTimers();
    const baseMs = new Date('2026-11-29T12:00:00.000Z').getTime();
    vi.setSystemTime(baseMs);

    const ticket: KdsTicketView = {
      orderId: '019372a1-0000-7000-8000-000000000201',
      orderNumber: 'ORD-201',
      tableCode: 'T05',
      tableLabel: 'Table 5',
      roundNo: 1,
      orderStatus: 'in_progress',
      earliestFiredAt: '2026-11-29T12:00:00.000Z',
      allergens: ['peanuts', 'sesame'],
      items: [
        {
          id: '019372a1-0000-7000-8000-000000000202',
          orderId: '019372a1-0000-7000-8000-000000000201',
          itemId: '019372a1-0000-7000-8000-000000000203',
          name: 'Smoked Paneer Tikka',
          variantName: null,
          modifiers: ['Extra Char'],
          qty: 2,
          course: 1,
          allergens: ['peanuts', 'sesame'],
          notes: 'No nuts garnish',
          status: 'fired',
          stationId: 'st-grill',
          stationName: 'Tandoor',
          prepTargetS: 100,
          firedAt: '2026-11-29T12:00:00.000Z',
          readyAt: null,
        },
      ],
    };

    render(
      <KdsBoard
        role="kitchen"
        tickets={[ticket]}
        stations={[{ id: 'st-grill', name: 'Tandoor', color: '#dc2626' }]}
        thresholds={DEFAULT_KDS_THRESHOLDS}
        onStartPreparing={vi.fn()}
        onBump={vi.fn()}
        onRecall={vi.fn()}
        onServe={vi.fn()}
      />,
    );

    expect(screen.getByRole('alert').textContent).toContain('ALLERGY ALERT: PEANUTS, SESAME');
    const card = screen.getByRole('article');
    expect(card.getAttribute('style')).toContain('rgb(22, 163, 74)'); // normal (#16a34a)
    expect(screen.queryByText(/OVERDUE/)).toBeNull();

    // Floor maxTarget in KdsBoard is Math.max(prepTargetS, 300) -> 300s (warn >=150s, urgent >=300s, overdue >=375s)
    // Advance +155s (52% >= warnPct 50%)
    act(() => {
      vi.advanceTimersByTime(155_000);
    });
    expect(card.getAttribute('style')).toContain('rgb(217, 119, 6)'); // warn (#d97706)

    // Advance +150s -> total 305s (102% >= urgentPct 100%)
    act(() => {
      vi.advanceTimersByTime(150_000);
    });
    expect(card.getAttribute('style')).toContain('rgb(220, 38, 38)'); // urgent (#dc2626)

    // Advance +80s -> total 385s (128% >= chimeOverPct 125%)
    act(() => {
      vi.advanceTimersByTime(80_000);
    });
    expect(card.getAttribute('style')).toContain('rgb(153, 27, 27)'); // overdue (#991b1b)
    expect(screen.getByText(/OVERDUE/)).toBeTruthy();
  });
});
