import type { GameEngine, GameMoveResult } from './index.js';

export type TicTacToeMark = 'X' | 'O' | null;

export interface TicTacToeState {
  readonly kind: 'tictactoe';
  readonly seed: number;
  readonly playerIds: readonly string[];
  readonly board: readonly TicTacToeMark[];
  readonly turnIndex: number;
  readonly moveCount: number;
  readonly winnerId: string | null;
  readonly isDraw: boolean;
  readonly finished: boolean;
  readonly scores: Readonly<Record<string, number>>;
}

export interface TicTacToeMove {
  readonly cell: number;
}

const WIN_LINES: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

function checkWinner(board: readonly TicTacToeMark[]): 'X' | 'O' | null {
  for (const [a, b, c] of WIN_LINES) {
    const cellA = board[a];
    if (cellA !== null && cellA !== undefined && cellA === board[b] && cellA === board[c]) {
      return cellA;
    }
  }
  return null;
}

export class TicTacToeEngine implements GameEngine<TicTacToeState, TicTacToeMove> {
  readonly type = 'tictactoe' as const;

  init(seed: number, playerIds: readonly string[]): TicTacToeState {
    const scores: Record<string, number> = {};
    for (const id of playerIds) {
      scores[id] = 0;
    }
    return {
      kind: 'tictactoe',
      seed,
      playerIds: [...playerIds],
      board: Array.from({ length: 9 }, () => null),
      turnIndex: 0,
      moveCount: 0,
      winnerId: null,
      isDraw: false,
      finished: false,
      scores,
    };
  }

  applyMove(
    state: TicTacToeState,
    playerId: string,
    move: TicTacToeMove,
  ): GameMoveResult<TicTacToeState> {
    if (state.finished) {
      return { ok: false, state, reason: 'Game already finished' };
    }
    if (!Number.isInteger(move.cell) || move.cell < 0 || move.cell >= 9) {
      return { ok: false, state, reason: 'Cell must be 0..8' };
    }
    if (state.board[move.cell] !== null) {
      return { ok: false, state, reason: 'Cell already occupied' };
    }
    const isSolo = state.playerIds.length === 1;
    const expectedPlayer = state.playerIds[state.turnIndex];
    if (!isSolo && playerId !== expectedPlayer) {
      return { ok: false, state, reason: 'Not your turn' };
    }
    if (!state.playerIds.includes(playerId)) {
      return { ok: false, state, reason: 'Player is not in this game room' };
    }

    const mark: 'X' | 'O' = state.turnIndex % 2 === 0 ? 'X' : 'O';
    const nextBoard = state.board.map((c, idx) => (idx === move.cell ? mark : c));
    let winMark = checkWinner(nextBoard);
    let moveCount = state.moveCount + 1;

    // Solo mode: deterministic CPU opponent responds on first open cell (center priority)
    if (isSolo && winMark === null && moveCount < 9) {
      const priorityOrder = [4, 0, 2, 6, 8, 1, 3, 5, 7];
      const botCell = priorityOrder.find((idx) => nextBoard[idx] === null);
      if (botCell !== undefined) {
        nextBoard[botCell] = 'O';
        moveCount += 1;
        winMark = checkWinner(nextBoard);
      }
    }

    const isDraw = winMark === null && nextBoard.every((c) => c !== null);
    const finished = winMark !== null || isDraw;
    let winnerId: string | null = null;
    const nextScores: Record<string, number> = { ...state.scores };

    if (winMark === 'X') {
      winnerId = state.playerIds[0] ?? null;
      if (winnerId !== null) {
        nextScores[winnerId] = 100;
      }
    } else if (winMark === 'O' && !isSolo) {
      winnerId = state.playerIds[1] ?? null;
      if (winnerId !== null) {
        nextScores[winnerId] = 100;
      }
    } else if (isDraw) {
      for (const id of state.playerIds) {
        nextScores[id] = 40;
      }
    }

    return {
      ok: true,
      state: {
        ...state,
        board: nextBoard,
        turnIndex: isSolo ? 0 : (state.turnIndex + 1) % Math.max(1, state.playerIds.length),
        moveCount,
        winnerId,
        isDraw,
        finished,
        scores: nextScores,
      },
    };
  }

  isFinished(state: TicTacToeState): boolean {
    return state.finished;
  }
}
