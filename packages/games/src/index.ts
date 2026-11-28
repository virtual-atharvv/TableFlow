import { z } from 'zod';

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
