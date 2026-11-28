import type { GameEngine, GameMoveResult } from './index.js';

export interface Connect4State {
  readonly kind: 'connect4';
  readonly seed: number;
  readonly playerIds: readonly string[];
  readonly rows: 6;
  readonly cols: 7;
  // Flat row-major grid: 6 * 7 = 42 cells (null | 0 | 1)
  readonly grid: readonly (0 | 1 | null)[];
  readonly turnIndex: 0 | 1;
  readonly moveCount: number;
  readonly winnerId: string | null;
  readonly isDraw: boolean;
  readonly finished: boolean;
  readonly scores: Readonly<Record<string, number>>;
}

export interface Connect4Move {
  readonly col: number;
}

const ROWS = 6;
const COLS = 7;

function hasConnect4Win(grid: readonly (0 | 1 | null)[], slot: 0 | 1): boolean {
  const at = (r: number, c: number) => grid[r * COLS + c];
  // Horizontal
  for (let r = 0; r < ROWS; r += 1) {
    for (let c = 0; c <= COLS - 4; c += 1) {
      if (at(r, c) === slot && at(r, c + 1) === slot && at(r, c + 2) === slot && at(r, c + 3) === slot) {
        return true;
      }
    }
  }
  // Vertical
  for (let c = 0; c < COLS; c += 1) {
    for (let r = 0; r <= ROWS - 4; r += 1) {
      if (at(r, c) === slot && at(r + 1, c) === slot && at(r + 2, c) === slot && at(r + 3, c) === slot) {
        return true;
      }
    }
  }
  // Diagonal down-right
  for (let r = 0; r <= ROWS - 4; r += 1) {
    for (let c = 0; c <= COLS - 4; c += 1) {
      if (
        at(r, c) === slot &&
        at(r + 1, c + 1) === slot &&
        at(r + 2, c + 2) === slot &&
        at(r + 3, c + 3) === slot
      ) {
        return true;
      }
    }
  }
  // Diagonal up-right
  for (let r = 3; r < ROWS; r += 1) {
    for (let c = 0; c <= COLS - 4; c += 1) {
      if (
        at(r, c) === slot &&
        at(r - 1, c + 1) === slot &&
        at(r - 2, c + 2) === slot &&
        at(r - 3, c + 3) === slot
      ) {
        return true;
      }
    }
  }
  return false;
}

export class Connect4Engine implements GameEngine<Connect4State, Connect4Move> {
  readonly type = 'connect4' as const;

  init(seed: number, playerIds: readonly string[]): Connect4State {
    const scores: Record<string, number> = {};
    for (const id of playerIds) {
      scores[id] = 0;
    }
    return {
      kind: 'connect4',
      seed,
      playerIds: [...playerIds],
      rows: ROWS,
      cols: COLS,
      grid: Array.from({ length: ROWS * COLS }, () => null),
      turnIndex: 0,
      moveCount: 0,
      winnerId: null,
      isDraw: false,
      finished: false,
      scores,
    };
  }

  applyMove(
    state: Connect4State,
    playerId: string,
    move: Connect4Move,
  ): GameMoveResult<Connect4State> {
    if (state.finished) {
      return { ok: false, state, reason: 'Game already finished' };
    }
    if (!Number.isInteger(move.col) || move.col < 0 || move.col >= COLS) {
      return { ok: false, state, reason: 'Column must be 0..6' };
    }
    if (!state.playerIds.includes(playerId)) {
      return { ok: false, state, reason: 'Player is not in this game room' };
    }
    const isSolo = state.playerIds.length === 1;
    if (!isSolo && state.playerIds[state.turnIndex] !== playerId) {
      return { ok: false, state, reason: 'Not your turn' };
    }

    const dropInCol = (g: (0 | 1 | null)[], col: number, disc: 0 | 1): boolean => {
      for (let r = ROWS - 1; r >= 0; r -= 1) {
        const idx = r * COLS + col;
        if (g[idx] === null) {
          g[idx] = disc;
          return true;
        }
      }
      return false;
    };

    const nextGrid = [...state.grid];
    const placed = dropInCol(nextGrid, move.col, state.turnIndex);
    if (!placed) {
      return { ok: false, state, reason: 'Column is full' };
    }

    let moveCount = state.moveCount + 1;
    let wonSlot: 0 | 1 | null = hasConnect4Win(nextGrid, state.turnIndex) ? state.turnIndex : null;

    if (isSolo && wonSlot === null && moveCount < ROWS * COLS) {
      const botOrder = [3, 2, 4, 1, 5, 0, 6];
      const botCol = botOrder.find((c) => nextGrid[c] === null);
      if (botCol !== undefined && dropInCol(nextGrid, botCol, 1)) {
        moveCount += 1;
        if (hasConnect4Win(nextGrid, 1)) {
          wonSlot = 1;
        }
      }
    }

    const isDraw = wonSlot === null && moveCount >= ROWS * COLS;
    const finished = wonSlot !== null || isDraw;
    let winnerId: string | null = null;
    const nextScores: Record<string, number> = { ...state.scores };

    if (wonSlot === 0) {
      winnerId = state.playerIds[0] ?? null;
      if (winnerId !== null) {
        nextScores[winnerId] = 150;
      }
    } else if (wonSlot === 1 && !isSolo) {
      winnerId = state.playerIds[1] ?? null;
      if (winnerId !== null) {
        nextScores[winnerId] = 150;
      }
    } else if (isDraw) {
      for (const id of state.playerIds) {
        nextScores[id] = 50;
      }
    }

    return {
      ok: true,
      state: {
        ...state,
        grid: nextGrid,
        turnIndex: isSolo ? 0 : state.turnIndex === 0 ? 1 : 0,
        moveCount,
        winnerId,
        isDraw,
        finished,
        scores: nextScores,
      },
    };
  }

  isFinished(state: Connect4State): boolean {
    return state.finished;
  }
}
