import { describe, expect, it } from 'vitest';
import {
  buildPairCooldownKey,
  computeDisconnectDeadlineMs,
  computeHeartbeatIntervalMs,
  computePresenceTtlSeconds,
  evaluateForfeitRewardEligibility,
  evaluateGameRoomDisconnectTransition,
  formatDisconnectCountdown,
  isDeadlineExpired,
} from './forfeit.js';

describe('game disconnect deadline, transitions, and anti-farming rules', () => {
  const baseMs = 1_764_500_000_000;

  it('computes deadlines, presence TTL/heartbeats, expiry, and M:SS countdown formatting', () => {
    const deadline = computeDisconnectDeadlineMs(baseMs, 30_000);
    expect(deadline).toBe(baseMs + 30_000);
    expect(isDeadlineExpired(null, deadline)).toBe(false);
    expect(isDeadlineExpired(deadline, deadline - 1)).toBe(false);
    expect(isDeadlineExpired(deadline, deadline)).toBe(true);

    expect(formatDisconnectCountdown(deadline, deadline - 23_000)).toEqual({
      remainingSeconds: 23,
      label: '0:23',
    });
    expect(formatDisconnectCountdown(new Date(deadline).toISOString(), deadline + 5_000)).toEqual({
      remainingSeconds: 0,
      label: '0:00',
    });
    expect(formatDisconnectCountdown('invalid-date', baseMs)).toEqual({
      remainingSeconds: 0,
      label: '0:00',
    });

    expect(computePresenceTtlSeconds(30_000)).toBe(10);
    expect(computePresenceTtlSeconds(800)).toBe(2);
    expect(computeHeartbeatIntervalMs(30_000)).toBe(5_000);
  });

  it('never forfeits solo or lobby rooms, forfeits when one player expires, and abandons when all expire', () => {
    const solo = evaluateGameRoomDisconnectTransition({
      mode: 'solo',
      status: 'active',
      players: [
        { participantId: 'p1', tableId: 't1', score: 10, disconnectedAtMs: baseMs, disconnectDeadlineAtMs: baseMs },
        { participantId: 'p2', tableId: 't2', score: 0, disconnectedAtMs: null, disconnectDeadlineAtMs: null },
      ],
      nowMs: baseMs + 60_000,
    });
    expect(solo.action).toBe('none');

    const inGrace = evaluateGameRoomDisconnectTransition({
      mode: 'cross_table',
      status: 'active',
      players: [
        {
          participantId: 'p1',
          tableId: 't1',
          score: 0,
          disconnectedAtMs: baseMs,
          disconnectDeadlineAtMs: baseMs + 30_000,
        },
        { participantId: 'p2', tableId: 't2', score: 0, disconnectedAtMs: null, disconnectDeadlineAtMs: null },
      ],
      nowMs: baseMs + 29_000,
    });
    expect(inGrace.action).toBe('none');

    const forfeit = evaluateGameRoomDisconnectTransition({
      mode: 'cross_table',
      status: 'active',
      players: [
        {
          participantId: 'p1',
          tableId: 't1',
          score: 0,
          disconnectedAtMs: baseMs,
          disconnectDeadlineAtMs: baseMs + 30_000,
        },
        { participantId: 'p2', tableId: 't2', score: 15, disconnectedAtMs: null, disconnectDeadlineAtMs: null },
      ],
      nowMs: baseMs + 31_000,
    });
    expect(forfeit).toEqual({
      action: 'forfeit',
      finishReason: 'forfeit',
      winnerParticipantId: 'p2',
      forfeitedParticipantIds: ['p1'],
    });

    const bothGone = evaluateGameRoomDisconnectTransition({
      mode: 'cross_table',
      status: 'active',
      players: [
        {
          participantId: 'p1',
          tableId: 't1',
          score: 10,
          disconnectedAtMs: baseMs,
          disconnectDeadlineAtMs: baseMs + 30_000,
        },
        {
          participantId: 'p2',
          tableId: 't2',
          score: 20,
          disconnectedAtMs: baseMs + 500,
          disconnectDeadlineAtMs: baseMs + 30_500,
        },
      ],
      nowMs: baseMs + 31_000,
    });
    expect(bothGone).toEqual({
      action: 'abandon',
      finishReason: 'abandoned',
      winnerParticipantId: null,
      forfeitedParticipantIds: ['p1', 'p2'],
    });

    const tableForfeit = evaluateGameRoomDisconnectTransition({
      mode: 'table',
      status: 'active',
      players: [
        { participantId: 'p1', tableId: 't1', score: 0, disconnectedAtMs: baseMs, disconnectDeadlineAtMs: baseMs + 1000 },
        { participantId: 'p2', tableId: 't1', score: 0, disconnectedAtMs: null, disconnectDeadlineAtMs: null },
      ],
      nowMs: baseMs + 2000,
    });
    expect(tableForfeit.action).toBe('forfeit');
  });

  it('enforces forfeit reward anti-farming (min moves, table-mode block, pair cooldown, daily cap, idempotency)', () => {
    const base = {
      mode: 'cross_table' as const,
      finishReason: 'forfeit' as const,
      validMoveCount: 3,
      minValidMoves: 2,
      winnerTableId: 't2',
      forfeitedTableIds: ['t1'],
      pairOnCooldown: false,
      dailyWinsCount: 1,
      maxDailyWins: 3,
      alreadyGrantedForRoom: false,
    };

    expect(evaluateForfeitRewardEligibility(base)).toEqual({ eligible: true, denyReason: null });
    expect(evaluateForfeitRewardEligibility({ ...base, finishReason: 'abandoned' }).denyReason).toBe('not_forfeit');
    expect(evaluateForfeitRewardEligibility({ ...base, mode: 'table' }).denyReason).toBe('same_table_mode');
    expect(evaluateForfeitRewardEligibility({ ...base, forfeitedTableIds: ['t2'] }).denyReason).toBe(
      'same_table_players',
    );
    expect(evaluateForfeitRewardEligibility({ ...base, validMoveCount: 1 }).denyReason).toBe('insufficient_moves');
    expect(evaluateForfeitRewardEligibility({ ...base, pairOnCooldown: true }).denyReason).toBe('pair_cooldown');
    expect(evaluateForfeitRewardEligibility({ ...base, dailyWinsCount: 3 }).denyReason).toBe('daily_cap_reached');
    expect(evaluateForfeitRewardEligibility({ ...base, alreadyGrantedForRoom: true }).denyReason).toBe(
      'already_granted',
    );

    expect(buildPairCooldownKey('v1', 'accB', 'accA')).toBe(buildPairCooldownKey('v1', 'accA', 'accB'));
  });
});
