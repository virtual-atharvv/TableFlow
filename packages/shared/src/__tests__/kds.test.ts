import { describe, expect, it } from 'vitest';
import { computeKdsTimerState } from '../kds.js';

describe('computeKdsTimerState', () => {
  const firedAt = '2026-11-28T12:00:00.000Z';
  const firedMs = new Date(firedAt).getTime();

  it('transitions through normal, warn, urgent, and overdue chime thresholds cleanly', () => {
    expect(computeKdsTimerState(firedAt, 600, firedMs + 120_000)).toEqual({
      elapsedS: 120,
      pct: 20,
      urgency: 'normal',
      shouldChime: false,
    });
    expect(computeKdsTimerState(firedAt, 600, firedMs + 300_000)).toEqual({
      elapsedS: 300,
      pct: 50,
      urgency: 'warn',
      shouldChime: false,
    });
    expect(computeKdsTimerState(firedAt, 600, firedMs + 600_000)).toEqual({
      elapsedS: 600,
      pct: 100,
      urgency: 'urgent',
      shouldChime: false,
    });
    expect(computeKdsTimerState(firedAt, 600, firedMs + 780_000)).toEqual({
      elapsedS: 780,
      pct: 130,
      urgency: 'overdue',
      shouldChime: true,
    });
  });

  it('clamps future timestamps cleanly at 0s elapsed', () => {
    expect(computeKdsTimerState(firedAt, 600, firedMs - 5000).elapsedS).toBe(0);
  });
});
