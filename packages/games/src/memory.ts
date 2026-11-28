import { createSeededRng, type GameEngine, type GameMoveResult } from './index.js';

export interface MemoryState {
  readonly kind: 'memory';
  readonly seed: number;
  readonly playerIds: readonly string[];
  readonly deck: readonly string[]; // 12 shuffled emoji symbols (6 pairs)
  readonly matched: readonly boolean[];
  readonly turnIndex: number;
  readonly movesCount: number;
  readonly scores: Readonly<Record<string, number>>;
  readonly winnerId: string | null;
  readonly finished: boolean;
}

export interface MemoryMove {
  readonly firstIndex: number;
  readonly secondIndex: number;
}

const MEMORY_SYMBOLS = ['CHAI', 'NAAN', 'CURRY', 'MANGO', 'PANEER', 'KEBAB'] as const;

export class MemoryEngine implements GameEngine<MemoryState, MemoryMove> {
  readonly type = 'memory' as const;

  init(seed: number, playerIds: readonly string[]): MemoryState {
    const rng = createSeededRng(seed);
    const deck = [...MEMORY_SYMBOLS, ...MEMORY_SYMBOLS];
    for (let i = deck.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = deck[i];
      const swap = deck[j];
      if (tmp !== undefined && swap !== undefined) {
        deck[i] = swap;
        deck[j] = tmp;
      }
    }
    const scores: Record<string, number> = {};
    for (const id of playerIds) {
      scores[id] = 0;
    }
    return {
      kind: 'memory',
      seed,
      playerIds: [...playerIds],
      deck,
      matched: Array.from({ length: deck.length }, () => false),
      turnIndex: 0,
      movesCount: 0,
      scores,
      winnerId: null,
      finished: false,
    };
  }

  applyMove(
    state: MemoryState,
    playerId: string,
    move: MemoryMove,
  ): GameMoveResult<MemoryState> {
    if (state.finished) {
      return { ok: false, state, reason: 'Memory game already finished' };
    }
    if (!state.playerIds.includes(playerId)) {
      return { ok: false, state, reason: 'Player is not in this game room' };
    }
    const isSolo = state.playerIds.length === 1;
    if (!isSolo && state.playerIds[state.turnIndex] !== playerId) {
      return { ok: false, state, reason: 'Not your turn' };
    }
    if (
      !Number.isInteger(move.firstIndex) ||
      !Number.isInteger(move.secondIndex) ||
      move.firstIndex < 0 ||
      move.secondIndex < 0 ||
      move.firstIndex >= state.deck.length ||
      move.secondIndex >= state.deck.length ||
      move.firstIndex === move.secondIndex
    ) {
      return { ok: false, state, reason: 'Select two distinct valid card positions' };
    }
    if (state.matched[move.firstIndex] === true || state.matched[move.secondIndex] === true) {
      return { ok: false, state, reason: 'Card already matched' };
    }

    const isPair = state.deck[move.firstIndex] === state.deck[move.secondIndex];
    const nextMatched = state.matched.map((m, idx) =>
      isPair && (idx === move.firstIndex || idx === move.secondIndex) ? true : m,
    );
    const nextScores: Record<string, number> = {
      ...state.scores,
      [playerId]: (state.scores[playerId] ?? 0) + (isPair ? 25 : 0),
    };
    const finished = nextMatched.every(Boolean);

    let winnerId: string | null = null;
    if (finished) {
      let bestScore = -1;
      for (const pid of state.playerIds) {
        const s = nextScores[pid] ?? 0;
        if (s > bestScore) {
          bestScore = s;
          winnerId = pid;
        }
      }
    }

    return {
      ok: true,
      state: {
        ...state,
        matched: nextMatched,
        turnIndex: isSolo || isPair ? state.turnIndex : (state.turnIndex + 1) % state.playerIds.length,
        movesCount: state.movesCount + 1,
        scores: nextScores,
        winnerId,
        finished,
      },
    };
  }

  isFinished(state: MemoryState): boolean {
    return state.finished;
  }
}

export function redactMemoryState(state: MemoryState): Omit<MemoryState, 'deck'> & {
  readonly deck: ReadonlyArray<string | null>;
} {
  return {
    ...state,
    deck: state.deck.map((sym, idx) => (state.matched[idx] === true || state.finished ? sym : null)),
  };
}
