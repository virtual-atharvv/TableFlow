import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  GameRoomView,
  GuestLoyaltySummary,
  GuestRedeemResult,
  GuestWifiView,
  LeaderboardEntry,
} from '@tableflow/shared';
import { EngageSheet } from './EngageSheet.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('EngageSheet Wi-Fi, Loyalty & Games tabs', () => {
  const lockedWifi: GuestWifiView = {
    configured: true,
    unlocked: false,
    gateMode: 'after_first_order',
    ssid: 'SpiceCo-Guest',
    security: 'WPA2',
    hidden: false,
    password: null,
    qrPayload: null,
    unlockReason: 'Place an order first',
  };

  const unlockedWifi: GuestWifiView = {
    configured: true,
    unlocked: true,
    gateMode: 'always',
    ssid: 'SpiceCo-Guest',
    security: 'WPA2',
    hidden: false,
    password: 'chai-password-42',
    qrPayload: 'WIFI:T:WPA;S:SpiceCo-Guest;P:chai-password-42;;',
    unlockReason: null,
  };

  const loyaltyUnlinked: GuestLoyaltySummary = {
    linked: false,
    pointsBalance: 150,
    lifetimePoints: 150,
    tier: 'silver',
    rewards: [
      { id: 'rw-1', name: 'Free Masala Chai', pointsCost: 100, type: 'free_item', value: 1, stock: null, active: true },
    ],
    redemptions: [],
    ledger: [],
  };

  const loyaltyLinked: GuestLoyaltySummary = {
    linked: true,
    pointsBalance: 250,
    lifetimePoints: 250,
    tier: 'gold',
    rewards: [
      { id: 'rw-1', name: 'Free Masala Chai', pointsCost: 100, type: 'free_item', value: 1, stock: null, active: true },
    ],
    redemptions: [],
    ledger: [],
  };

  const tttRoom: GameRoomView = {
    id: 'room-ttt',
    venueId: 'v-1',
    seed: 1,
    gameType: 'tictactoe',
    mode: 'solo',
    status: 'active',
    pointsAwarded: 25,
    state: { board: ['X', null, null, null, null, null, null, null, null] },
    players: [],
  };

  const triviaRoom: GameRoomView = {
    id: 'room-triv',
    venueId: 'v-1',
    seed: 2,
    gameType: 'trivia',
    mode: 'solo',
    status: 'active',
    state: {
      currentRound: 0,
      questions: [{ prompt: 'Capital spice of Malabar?', options: ['Black Pepper', 'Saffron'] }],
    },
    players: [],
  };

  const lobbyRoom: GameRoomView = {
    id: 'room-lobby',
    venueId: 'v-1',
    seed: 3,
    gameType: 'connect4',
    mode: 'cross_table',
    status: 'lobby',
    state: {},
    players: [],
  };

  const leaderboard: LeaderboardEntry[] = [
    { id: 'lb-1', participantLabel: 'Diya', gameType: 'tictactoe', score: 120, period: 'daily' },
  ];

  it('covers loading, locked refresh, unlocked password reveal/copy, rewards opt-in & redeem errors, and close', async () => {
    const onClose = vi.fn();
    const onRefreshWifi = vi.fn(async () => undefined);
    const onOptInLoyalty = vi
      .fn(async () => undefined)
      .mockRejectedValueOnce(new Error('Invalid email'));
    const onRedeemReward = vi
      .fn<() => Promise<GuestRedeemResult>>()
      .mockRejectedValueOnce(new Error('Already claimed'))
      .mockResolvedValueOnce({
        redemptionId: 'red-1',
        code: 'CHAI-100',
        rewardName: 'Free Masala Chai',
        pointsSpent: 100,
        pointsBalance: 150,
        appliedBillId: null,
        discountAppliedMinor: 0,
      });

    const { rerender } = render(
      <EngageSheet
        wifi={null}
        loyalty={null}
        rooms={[]}
        activeRoom={null}
        leaderboard={[]}
        onClose={onClose}
        onRefreshWifi={onRefreshWifi}
        onOptInLoyalty={onOptInLoyalty}
        onRedeemReward={onRedeemReward}
        onStartGame={vi.fn(async () => undefined)}
        onJoinGame={vi.fn(async () => undefined)}
        onMakeMove={vi.fn(async () => undefined)}
      />,
    );

    expect(screen.getByText(/Loading Wi-Fi status/i)).toBeTruthy();

    rerender(
      <EngageSheet
        wifi={lockedWifi}
        loyalty={loyaltyUnlinked}
        rooms={[lobbyRoom]}
        activeRoom={tttRoom}
        leaderboard={leaderboard}
        onClose={onClose}
        onRefreshWifi={onRefreshWifi}
        onOptInLoyalty={onOptInLoyalty}
        onRedeemReward={onRedeemReward}
        onStartGame={vi.fn(async () => undefined)}
        onJoinGame={vi.fn(async () => undefined)}
        onMakeMove={vi.fn(async () => undefined)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Check Unlock Status' }));
    expect(onRefreshWifi).toHaveBeenCalled();

    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    rerender(
      <EngageSheet
        wifi={unlockedWifi}
        loyalty={loyaltyUnlinked}
        rooms={[lobbyRoom]}
        activeRoom={tttRoom}
        leaderboard={leaderboard}
        onClose={onClose}
        onRefreshWifi={onRefreshWifi}
        onOptInLoyalty={onOptInLoyalty}
        onRedeemReward={onRedeemReward}
        onStartGame={vi.fn(async () => undefined)}
        onJoinGame={vi.fn(async () => undefined)}
        onMakeMove={vi.fn(async () => undefined)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Show Password' }));
    expect(screen.getByText('chai-password-42')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy Password' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Copied!' })).toBeTruthy();
    });

    // Rewards tab: unlinked opt-in fail -> retry ok
    fireEvent.click(screen.getByRole('button', { name: 'Rewards' }));
    fireEvent.change(screen.getByLabelText('Email for rewards'), { target: { value: 'diya@spice.co' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save +100 Bonus' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Invalid email');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save +100 Bonus' }));

    // Linked rewards: redeem failure then redeem success
    rerender(
      <EngageSheet
        wifi={unlockedWifi}
        loyalty={loyaltyLinked}
        rooms={[lobbyRoom]}
        activeRoom={tttRoom}
        leaderboard={leaderboard}
        onClose={onClose}
        onRefreshWifi={onRefreshWifi}
        onOptInLoyalty={onOptInLoyalty}
        onRedeemReward={onRedeemReward}
        onStartGame={vi.fn(async () => undefined)}
        onJoinGame={vi.fn(async () => undefined)}
        onMakeMove={vi.fn(async () => undefined)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Redeem' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Already claimed');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Redeem' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('CHAI-100');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Close engage' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('covers Games tab: start solo/cross-table, TicTacToe move, Trivia move, lobbies & leaderboard', async () => {
    const onStartGame = vi.fn(async () => undefined);
    const onJoinGame = vi.fn(async () => undefined);
    const onMakeMove = vi.fn(async () => undefined);

    const { rerender } = render(
      <EngageSheet
        wifi={unlockedWifi}
        loyalty={loyaltyLinked}
        rooms={[lobbyRoom]}
        activeRoom={tttRoom}
        leaderboard={leaderboard}
        onClose={vi.fn()}
        onRefreshWifi={vi.fn(async () => undefined)}
        onOptInLoyalty={vi.fn(async () => undefined)}
        onRedeemReward={vi.fn()}
        onStartGame={onStartGame}
        onJoinGame={onJoinGame}
        onMakeMove={onMakeMove}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Play Games' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tic-Tac-Toe (Solo)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Host Cross-Table Match' }));
    expect(onStartGame).toHaveBeenCalledWith('tictactoe', 'solo');
    expect(onStartGame).toHaveBeenCalledWith('tictactoe', 'cross_table');

    fireEvent.click(screen.getByRole('button', { name: 'Play 2' }));
    expect(onMakeMove).toHaveBeenCalledWith('room-ttt', { cell: 1 });

    fireEvent.click(screen.getByRole('button', { name: /Join connect4/i }));
    expect(onJoinGame).toHaveBeenCalledWith('room-lobby');
    expect(screen.getByText(/Diya · tictactoe · 120 pts/i)).toBeTruthy();

    rerender(
      <EngageSheet
        wifi={unlockedWifi}
        loyalty={loyaltyLinked}
        rooms={[]}
        activeRoom={triviaRoom}
        leaderboard={[]}
        onClose={vi.fn()}
        onRefreshWifi={vi.fn(async () => undefined)}
        onOptInLoyalty={vi.fn(async () => undefined)}
        onRedeemReward={vi.fn()}
        onStartGame={onStartGame}
        onJoinGame={onJoinGame}
        onMakeMove={onMakeMove}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Black Pepper' }));
    expect(onMakeMove).toHaveBeenCalledWith('room-triv', { optionIndex: 0 });
  });

  it('shows live "Opponent disconnected, 0:23" countdown and forfeit/abandoned outcome banners', () => {
    vi.useFakeTimers();
    const baseNow = new Date('2026-11-30T10:00:00.000Z').getTime();
    vi.setSystemTime(baseNow);
    const deadlineIso = new Date(baseNow + 23_000).toISOString();

    const activeDisconnectRoom: GameRoomView = {
      id: 'room-dc',
      venueId: 'v-1',
      seed: 9,
      gameType: 'tictactoe',
      mode: 'cross_table',
      status: 'active',
      finishReason: null,
      disconnectDeadlineAt: deadlineIso,
      validMoveCount: 2,
      state: { board: ['X', 'O', null, null, null, null, null, null, null] },
      players: [
        { participantId: 'p-me', tableId: 't-1', score: 0, result: null, disconnectedAt: null, disconnectDeadlineAt: null },
        {
          participantId: 'p-opp',
          tableId: 't-2',
          score: 0,
          result: null,
          disconnectedAt: new Date(baseNow - 7000).toISOString(),
          disconnectDeadlineAt: deadlineIso,
        },
      ],
    };

    const { rerender } = render(
      <EngageSheet
        wifi={unlockedWifi}
        loyalty={loyaltyLinked}
        rooms={[]}
        activeRoom={activeDisconnectRoom}
        leaderboard={[]}
        myParticipantId="p-me"
        onClose={vi.fn()}
        onRefreshWifi={vi.fn(async () => undefined)}
        onOptInLoyalty={vi.fn(async () => undefined)}
        onRedeemReward={vi.fn()}
        onStartGame={vi.fn(async () => undefined)}
        onJoinGame={vi.fn(async () => undefined)}
        onMakeMove={vi.fn(async () => undefined)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Play Games' }));
    expect(screen.getByText(/Opponent disconnected, 0:23/)).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByText(/Opponent disconnected, 0:22/)).toBeTruthy();

    rerender(
      <EngageSheet
        wifi={unlockedWifi}
        loyalty={loyaltyLinked}
        rooms={[]}
        activeRoom={{
          ...activeDisconnectRoom,
          status: 'finished',
          finishReason: 'forfeit',
          disconnectDeadlineAt: null,
          pointsAwarded: 30,
          players: [
            { participantId: 'p-me', tableId: 't-1', score: 0, result: 'win' },
            { participantId: 'p-opp', tableId: 't-2', score: 0, result: 'forfeit' },
          ],
        }}
        leaderboard={[]}
        myParticipantId="p-me"
        onClose={vi.fn()}
        onRefreshWifi={vi.fn(async () => undefined)}
        onOptInLoyalty={vi.fn(async () => undefined)}
        onRedeemReward={vi.fn()}
        onStartGame={vi.fn(async () => undefined)}
        onJoinGame={vi.fn(async () => undefined)}
        onMakeMove={vi.fn(async () => undefined)}
      />,
    );
    expect(screen.getByText(/Opponent forfeited — You win! \(\+30 pts\)/)).toBeTruthy();

    rerender(
      <EngageSheet
        wifi={unlockedWifi}
        loyalty={loyaltyLinked}
        rooms={[]}
        activeRoom={{
          ...activeDisconnectRoom,
          status: 'abandoned',
          finishReason: 'abandoned',
          disconnectDeadlineAt: null,
          players: [
            { participantId: 'p-me', tableId: 't-1', score: 0, result: 'abandoned' },
            { participantId: 'p-opp', tableId: 't-2', score: 0, result: 'abandoned' },
          ],
        }}
        leaderboard={[]}
        myParticipantId="p-me"
        onClose={vi.fn()}
        onRefreshWifi={vi.fn(async () => undefined)}
        onOptInLoyalty={vi.fn(async () => undefined)}
        onRedeemReward={vi.fn()}
        onStartGame={vi.fn(async () => undefined)}
        onJoinGame={vi.fn(async () => undefined)}
        onMakeMove={vi.fn(async () => undefined)}
      />,
    );
    expect(screen.getByText(/Match abandoned — all players disconnected/i)).toBeTruthy();
  });

  it('supports guest privacy export and erasure controls in Rewards tab', async () => {
    const onExportPrivacyData = vi.fn(async () => ({
      exportedAt: '2026-11-30T10:00:00.000Z',
      participant: {
        id: 'p-1',
        sessionId: 's-1',
        displayName: 'Priya',
        excludedAllergens: [],
        joinedAt: '2026-11-30T09:00:00.000Z',
        guestProfileId: null,
      },
      profile: null,
      loyalty: null,
      orders: [],
      reviews: [],
    }));
    const onErasePrivacyData = vi.fn(async () => undefined);

    render(
      <EngageSheet
        wifi={unlockedWifi}
        loyalty={loyaltyLinked}
        rooms={[]}
        activeRoom={null}
        leaderboard={[]}
        onClose={vi.fn()}
        onRefreshWifi={vi.fn(async () => undefined)}
        onOptInLoyalty={vi.fn(async () => undefined)}
        onRedeemReward={vi.fn()}
        onStartGame={vi.fn(async () => undefined)}
        onJoinGame={vi.fn(async () => undefined)}
        onMakeMove={vi.fn(async () => undefined)}
        onExportPrivacyData={onExportPrivacyData}
        onErasePrivacyData={onErasePrivacyData}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Rewards' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download My Data' }));
    expect(await screen.findByText(/Exported 0 order\(s\) for Priya/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Erase Personal Data' }));
    expect(await screen.findByText(/Personal data anonymized cleanly/)).toBeTruthy();
  });
});
