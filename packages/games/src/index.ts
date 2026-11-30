import { z } from 'zod';
import { Connect4Engine, type Connect4Move, type Connect4State } from './connect4.js';
import { MemoryEngine, redactMemoryState, type MemoryMove, type MemoryState } from './memory.js';
import { TicTacToeEngine, type TicTacToeMove, type TicTacToeState } from './tictactoe.js';
import { redactTriviaState, TriviaEngine, type TriviaMove, type TriviaState } from './trivia.js';

export const GameTypeSchema = z.enum(['trivia', 'connect4', 'tictactoe', 'memory']);
export type GameType = z.infer<typeof GameTypeSchema>;

export interface GameMoveResult<TState> {
  readonly ok: boolean;
  readonly state: TState;
  readonly reason?: string | undefined;
}

export interface GameEngine<TState, TMove> {
  readonly type: GameType;
  init(seed: number, playerIds: readonly string[]): TState;
  applyMove(state: TState, playerId: string, move: TMove): GameMoveResult<TState>;
  isFinished(state: TState): boolean;
}

/**
 * Deterministic 32-bit PRNG (Mulberry32) from numeric seed.
 */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type AnyGameState = TicTacToeState | Connect4State | TriviaState | MemoryState;
export type AnyGameMove = TicTacToeMove | Connect4Move | TriviaMove | MemoryMove;

export function getGameEngine(type: GameType): GameEngine<AnyGameState, AnyGameMove> {
  switch (type) {
    case 'tictactoe':
      return new TicTacToeEngine() as unknown as GameEngine<AnyGameState, AnyGameMove>;
    case 'connect4':
      return new Connect4Engine() as unknown as GameEngine<AnyGameState, AnyGameMove>;
    case 'trivia':
      return new TriviaEngine() as unknown as GameEngine<AnyGameState, AnyGameMove>;
    case 'memory':
      return new MemoryEngine() as unknown as GameEngine<AnyGameState, AnyGameMove>;
  }
}

export function sanitizeGameStateForClient(state: AnyGameState): unknown {
  if (state.kind === 'trivia') {
    return redactTriviaState(state);
  }
  if (state.kind === 'memory') {
    return redactMemoryState(state);
  }
  return state;
}

export * from './tictactoe.js';
export * from './connect4.js';
export * from './trivia.js';
export * from './memory.js';
export * from './forfeit.js';
