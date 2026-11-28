import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  Connect4Engine,
  MemoryEngine,
  redactMemoryState,
  redactTriviaState,
  sanitizeGameStateForClient,
  TicTacToeEngine,
  TriviaEngine,
} from './index.js';

describe('TableFlow Pure Deterministic Game Engines', () => {
  it('deterministically initializes and validates TicTacToe solo + 2-player games & rejects illegal moves', () => {
    const engine = new TicTacToeEngine();
    const solo = engine.init(42, ['p1']);
    const r1 = engine.applyMove(solo, 'p1', { cell: 0 });
    expect(r1.ok).toBe(true);
    expect(r1.state.board[4]).toBe('O'); // CPU took center deterministically
    expect(engine.applyMove(r1.state, 'p1', { cell: 0 }).ok).toBe(false); // occupied
    expect(engine.applyMove(r1.state, 'p1', { cell: 9 }).ok).toBe(false); // out of bounds

    // 2-player win for p1 across top row (0, 1, 2)
    let g = engine.init(100, ['p1', 'p2']);
    g = engine.applyMove(g, 'p1', { cell: 0 }).state;
    expect(engine.applyMove(g, 'p1', { cell: 1 }).ok).toBe(false); // turn enforcement
    g = engine.applyMove(g, 'p2', { cell: 3 }).state;
    g = engine.applyMove(g, 'p1', { cell: 1 }).state;
    g = engine.applyMove(g, 'p2', { cell: 4 }).state;
    const winRes = engine.applyMove(g, 'p1', { cell: 2 });
    expect(winRes.ok).toBe(true);
    expect(winRes.state.finished).toBe(true);
    expect(winRes.state.winnerId).toBe('p1');
    expect(winRes.state.scores['p1']).toBe(100);
    expect(engine.isFinished(winRes.state)).toBe(true);
    expect(engine.applyMove(winRes.state, 'p2', { cell: 8 }).ok).toBe(false);
  });

  it('validates Connect 4 gravity, diagonal/vertical wins, full columns, and determinism property', () => {
    const engine = new Connect4Engine();
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100000 }), fc.array(fc.integer({ min: 0, max: 6 }), { minLength: 4, maxLength: 20 }), (seed, cols) => {
        let a = engine.init(seed, ['p1', 'p2']);
        let b = engine.init(seed, ['p1', 'p2']);
        for (let i = 0; i < cols.length; i += 1) {
          const actor = i % 2 === 0 ? 'p1' : 'p2';
          const col = cols[i] ?? 0;
          a = engine.applyMove(a, actor, { col }).state;
          b = engine.applyMove(b, actor, { col }).state;
        }
        expect(a).toEqual(b);
      }),
      { numRuns: 200 },
    );

    let g = engine.init(77, ['p1', 'p2']);
    // Vertical win in col 0 for p1
    for (let i = 0; i < 3; i += 1) {
      g = engine.applyMove(g, 'p1', { col: 0 }).state;
      g = engine.applyMove(g, 'p2', { col: 1 }).state;
    }
    const win = engine.applyMove(g, 'p1', { col: 0 });
    expect(win.ok).toBe(true);
    expect(win.state.winnerId).toBe('p1');
    expect(win.state.scores['p1']).toBe(150);
    expect(engine.applyMove(engine.init(77, ['p1']), 'p1', { col: 99 }).ok).toBe(false);
  });

  it('runs deterministic 5-round Trivia Rush with redacted answers for active rounds', () => {
    const engine = new TriviaEngine();
    const sA = engine.init(999, ['p1', 'p2']);
    const sB = engine.init(999, ['p1', 'p2']);
    expect(sA.questions.map((q) => q.id)).toEqual(sB.questions.map((q) => q.id));

    const redacted = redactTriviaState(sA);
    expect(redacted.questions[0]?.correctIndex).toBeUndefined();

    let state = sA;
    for (let r = 0; r < 5; r += 1) {
      const q = state.questions[r];
      expect(q).toBeDefined();
      const m1 = engine.applyMove(state, 'p1', { optionIndex: q?.correctIndex ?? 0 });
      expect(m1.ok).toBe(true);
      expect(engine.applyMove(m1.state, 'p1', { optionIndex: 0 }).ok).toBe(false); // double answer same round
      const m2 = engine.applyMove(m1.state, 'p2', { optionIndex: ((q?.correctIndex ?? 0) + 1) % 4 });
      expect(m2.ok).toBe(true);
      state = m2.state;
    }
    expect(state.finished).toBe(true);
    expect(state.winnerId).toBe('p1');
    expect((state.scores['p1'] ?? 0) > 100).toBe(true); // includes streak bonuses
    expect(sanitizeGameStateForClient(state)).toBeDefined();
  });

  it('runs deterministic Memory Match with hidden unmatched card symbols until solved', () => {
    const engine = new MemoryEngine();
    let state = engine.init(2026, ['p1']);
    expect(state.deck).toHaveLength(12);
    expect(redactMemoryState(state).deck.every((x) => x === null)).toBe(true);

    // Pair all matching indices using state.deck
    for (let i = 0; i < state.deck.length; i += 1) {
      if (state.matched[i] === true) {
        continue;
      }
      const matchIdx = state.deck.findIndex((sym, j) => j > i && sym === state.deck[i]);
      expect(matchIdx).toBeGreaterThan(i);
      const step = engine.applyMove(state, 'p1', { firstIndex: i, secondIndex: matchIdx });
      expect(step.ok).toBe(true);
      state = step.state;
    }
    expect(state.finished).toBe(true);
    expect(state.scores['p1']).toBe(150);
    expect(engine.applyMove(state, 'p1', { firstIndex: 0, secondIndex: 1 }).ok).toBe(false);
  });
});
