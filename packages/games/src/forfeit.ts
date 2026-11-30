export type GameFinishReason = 'normal' | 'forfeit' | 'abandoned';

export const DEFAULT_GAME_FORFEIT_MS = 30_000;
export const DEFAULT_GAME_FORFEIT_MIN_MOVES = 2;
export const DEFAULT_GAME_FORFEIT_PAIR_COOLDOWN_S = 3_600;
export const DEFAULT_MAX_GAME_WINS_PER_DAY = 3;

export interface PresencePlayerSnapshot {
  readonly participantId: string;
  readonly tableId: string;
  readonly score: number;
  readonly disconnectedAtMs: number | null;
  readonly disconnectDeadlineAtMs: number | null;
}

export type PresenceTransition =
  | { readonly action: 'none' }
  | {
      readonly action: 'forfeit';
      readonly finishReason: 'forfeit';
      readonly winnerParticipantId: string;
      readonly forfeitedParticipantIds: readonly string[];
    }
  | {
      readonly action: 'abandon';
      readonly finishReason: 'abandoned';
      readonly winnerParticipantId: null;
      readonly forfeitedParticipantIds: readonly string[];
    };

export function computePresenceTtlSeconds(forfeitMs: number): number {
  const safeMs = Math.max(200, forfeitMs);
  return Math.max(2, Math.min(10, Math.ceil(safeMs / 3000)));
}

export function computeHeartbeatIntervalMs(forfeitMs: number): number {
  const ttlMs = computePresenceTtlSeconds(forfeitMs) * 1000;
  return Math.max(250, Math.floor(ttlMs / 2));
}

export function computeDisconnectDeadlineMs(
  disconnectedAtMs: number,
  forfeitMs: number = DEFAULT_GAME_FORFEIT_MS,
): number {
  return disconnectedAtMs + Math.max(200, forfeitMs);
}

export function isDeadlineExpired(deadlineMs: number | null, nowMs: number): boolean {
  return deadlineMs !== null && nowMs >= deadlineMs;
}

export function formatDisconnectCountdown(
  deadlineMsOrIso: number | string,
  nowMs: number = Date.now(),
): { readonly remainingSeconds: number; readonly label: string } {
  const deadlineMs =
    typeof deadlineMsOrIso === 'string' ? Date.parse(deadlineMsOrIso) : deadlineMsOrIso;
  if (!Number.isFinite(deadlineMs)) {
    return { remainingSeconds: 0, label: '0:00' };
  }
  const remainingSeconds = Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));
  const mins = Math.floor(remainingSeconds / 60);
  const secs = String(remainingSeconds % 60).padStart(2, '0');
  return { remainingSeconds, label: `${mins}:${secs}` };
}

/**
 * Pure state-transition rule for player disconnections:
 * - Solo rooms never forfeit.
 * - Both `cross_table` and `table` active rooms track per-player `disconnectDeadlineAtMs`.
 * - If every player has an expired deadline -> `abandon` (`status='abandoned'`, no winner, no rewards).
 * - If at least one player expired while at least one remains active -> `forfeit` (remaining leader wins).
 */
export function evaluateGameRoomDisconnectTransition(input: {
  readonly mode: 'solo' | 'table' | 'cross_table';
  readonly status: string;
  readonly players: readonly PresencePlayerSnapshot[];
  readonly nowMs: number;
}): PresenceTransition {
  if (input.mode === 'solo' || input.status !== 'active' || input.players.length < 2) {
    return { action: 'none' };
  }

  const expired = input.players.filter((p) => isDeadlineExpired(p.disconnectDeadlineAtMs, input.nowMs));
  if (expired.length === 0) {
    return { action: 'none' };
  }

  const surviving = input.players.filter(
    (p) => !isDeadlineExpired(p.disconnectDeadlineAtMs, input.nowMs),
  );
  if (surviving.length === 0) {
    return {
      action: 'abandon',
      finishReason: 'abandoned',
      winnerParticipantId: null,
      forfeitedParticipantIds: expired.map((p) => p.participantId),
    };
  }

  // Deterministic winner selection among surviving players: highest score, earliest join tie-break
  const firstSurvivor = surviving[0];
  if (firstSurvivor === undefined) {
    return { action: 'none' };
  }
  let winner = firstSurvivor;
  for (const candidate of surviving.slice(1)) {
    if (candidate.score > winner.score) {
      winner = candidate;
    }
  }

  return {
    action: 'forfeit',
    finishReason: 'forfeit',
    winnerParticipantId: winner.participantId,
    forfeitedParticipantIds: expired.map((p) => p.participantId),
  };
}

export interface ForfeitRewardDecision {
  readonly eligible: boolean;
  readonly denyReason:
    | null
    | 'not_forfeit'
    | 'same_table_mode'
    | 'same_table_players'
    | 'insufficient_moves'
    | 'pair_cooldown'
    | 'daily_cap_reached'
    | 'already_granted';
}

/**
 * Anti-farming reward gate for disconnect forfeits:
 * - Explicit `table`-mode rule: same-table matches settle winner/forfeit status normally
 *   but do NOT award loyalty points (prevents same-table two-tab point farming).
 * - Cross-table forfeit wins award points only when >= minValidMoves were played,
 *   pair is outside cooldown window, under daily win cap, and not previously granted.
 */
export function evaluateForfeitRewardEligibility(input: {
  readonly mode: 'solo' | 'table' | 'cross_table';
  readonly finishReason: GameFinishReason;
  readonly validMoveCount: number;
  readonly minValidMoves?: number;
  readonly winnerTableId: string;
  readonly forfeitedTableIds: readonly string[];
  readonly pairOnCooldown: boolean;
  readonly dailyWinsCount: number;
  readonly maxDailyWins?: number;
  readonly alreadyGrantedForRoom: boolean;
}): ForfeitRewardDecision {
  const minMoves = input.minValidMoves ?? DEFAULT_GAME_FORFEIT_MIN_MOVES;
  const maxDaily = input.maxDailyWins ?? DEFAULT_MAX_GAME_WINS_PER_DAY;

  if (input.finishReason !== 'forfeit') {
    return { eligible: false, denyReason: 'not_forfeit' };
  }
  if (input.mode !== 'cross_table') {
    return { eligible: false, denyReason: 'same_table_mode' };
  }
  if (input.forfeitedTableIds.some((tid) => tid === input.winnerTableId)) {
    return { eligible: false, denyReason: 'same_table_players' };
  }
  if (input.validMoveCount < minMoves) {
    return { eligible: false, denyReason: 'insufficient_moves' };
  }
  if (input.alreadyGrantedForRoom) {
    return { eligible: false, denyReason: 'already_granted' };
  }
  if (input.pairOnCooldown) {
    return { eligible: false, denyReason: 'pair_cooldown' };
  }
  if (input.dailyWinsCount >= maxDaily) {
    return { eligible: false, denyReason: 'daily_cap_reached' };
  }
  return { eligible: true, denyReason: null };
}

export function buildPairCooldownKey(venueId: string, accountA: string, accountB: string): string {
  const [first, second] = accountA <= accountB ? [accountA, accountB] : [accountB, accountA];
  return `tf:game:forfeit-pair:${venueId}:${first}:${second}`;
}
