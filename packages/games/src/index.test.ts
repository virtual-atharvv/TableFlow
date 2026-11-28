import { describe, expect, it } from 'vitest';
import { createSeededRng } from './index.js';

describe('createSeededRng', () => {
  it('produces identical deterministic sequences for identical seeds', () => {
    const r1 = createSeededRng(42);
    const r2 = createSeededRng(42);
    const seq1 = Array.from({ length: 10 }, () => r1());
    const seq2 = Array.from({ length: 10 }, () => r2());
    expect(seq1).toEqual(seq2);
    for (const val of seq1) {
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThan(1);
    }
  });
});
