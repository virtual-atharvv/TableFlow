'use client';

import { useEffect, useState } from 'react';
import {
  type GameMode,
  type GameRoomView,
  type GameType,
  type GuestLoyaltySummary,
  type GuestRedeemResult,
  type GuestWifiView,
  type LeaderboardEntry,
} from '@tableflow/shared';
import { Button } from '@tableflow/ui';
import type { GuestPrivacyExportData } from '../lib/guest-api.js';

function formatCountdownClock(deadlineIso: string, nowMs: number): string {
  const deadlineMs = Date.parse(deadlineIso);
  if (!Number.isFinite(deadlineMs)) {
    return '0:00';
  }
  const secsTotal = Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));
  const mins = Math.floor(secsTotal / 60);
  const secs = String(secsTotal % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

interface EngageSheetProps {
  readonly wifi: GuestWifiView | null;
  readonly loyalty: GuestLoyaltySummary | null;
  readonly rooms: readonly GameRoomView[];
  readonly activeRoom: GameRoomView | null;
  readonly leaderboard: readonly LeaderboardEntry[];
  readonly myParticipantId?: string | null;
  readonly onClose: () => void;
  readonly onRefreshWifi: () => Promise<void>;
  readonly onOptInLoyalty: (email: string) => Promise<void>;
  readonly onRedeemReward: (rewardId: string) => Promise<GuestRedeemResult>;
  readonly onStartGame: (gameType: GameType, mode: GameMode) => Promise<void>;
  readonly onJoinGame: (roomId: string) => Promise<void>;
  readonly onMakeMove: (roomId: string, move: Record<string, unknown>) => Promise<void>;
  readonly onExportPrivacyData?: () => Promise<GuestPrivacyExportData>;
  readonly onErasePrivacyData?: () => Promise<void>;
}

export function EngageSheet({
  wifi,
  loyalty,
  rooms,
  activeRoom,
  leaderboard,
  myParticipantId = null,
  onClose,
  onRefreshWifi,
  onOptInLoyalty,
  onRedeemReward,
  onStartGame,
  onJoinGame,
  onMakeMove,
  onExportPrivacyData,
  onErasePrivacyData,
}: EngageSheetProps) {
  const [tab, setTab] = useState<'wifi' | 'rewards' | 'games'>('wifi');
  const [showPass, setShowPass] = useState(false);
  const [copiedPass, setCopiedPass] = useState(false);
  const [emailInput, setEmailInput] = useState('');
  const [redeemMsg, setRedeemMsg] = useState<string | null>(null);
  const [privacyStatus, setPrivacyStatus] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const opponentDeadlineIso =
    activeRoom !== null && activeRoom.status === 'active'
      ? (activeRoom.players.find(
          (p) =>
            (myParticipantId === null || p.participantId !== myParticipantId) &&
            p.disconnectDeadlineAt !== undefined &&
            p.disconnectDeadlineAt !== null,
        )?.disconnectDeadlineAt ??
        activeRoom.disconnectDeadlineAt ??
        null)
      : null;

  useEffect(() => {
    if (opponentDeadlineIso === null) {
      return;
    }
    setNowMs(Date.now());
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      clearInterval(id);
    };
  }, [opponentDeadlineIso]);

  const handleCopyWifi = async (pwd: string) => {
    try {
      const clip =
        typeof navigator !== 'undefined'
          ? (navigator as { clipboard?: { writeText?: (text: string) => Promise<void> } }).clipboard
          : undefined;
      if (clip?.writeText) {
        await clip.writeText(pwd);
      }
      setCopiedPass(true);
    } catch {
      setCopiedPass(true);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="engage-sheet-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 62,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'flex-end',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '560px',
          maxHeight: '90vh',
          overflowY: 'auto',
          backgroundColor: 'var(--tf-color-surface)',
          color: 'var(--tf-color-text)',
          borderTopLeftRadius: '16px',
          borderTopRightRadius: '16px',
          padding: '20px',
          display: 'grid',
          gap: '14px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 id="engage-sheet-title" style={{ margin: 0 }}>
            Wi-Fi, Rewards & Games
          </h2>
          <Button variant="secondary" onClick={onClose}>
            Close engage
          </Button>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {(
            [
              { id: 'wifi', label: 'Wi-Fi' },
              { id: 'rewards', label: 'Rewards' },
              { id: 'games', label: 'Play Games' },
            ] as const
          ).map((t) => (
            <Button
              key={t.id}
              variant={tab === t.id ? 'primary' : 'secondary'}
              onClick={() => {
                setTab(t.id);
                setErrMsg(null);
              }}
            >
              {t.label}
            </Button>
          ))}
        </div>

        {tab === 'wifi' ? (
          <section aria-label="Guest Wi-Fi" style={{ display: 'grid', gap: '10px' }}>
            {wifi === null ? (
              <p>Loading Wi-Fi status…</p>
            ) : !wifi.unlocked ? (
              <div style={{ padding: '12px', borderRadius: '10px', backgroundColor: '#fef3c7', color: '#92400e' }}>
                <strong>Wi-Fi Locked ({wifi.gateMode})</strong>
                <p style={{ margin: '4px 0 8px' }}>
                  {wifi.unlockReason ?? 'Complete required step to unlock Wi-Fi.'}
                </p>
                <Button variant="secondary" onClick={() => { void onRefreshWifi(); }}>
                  Check Unlock Status
                </Button>
              </div>
            ) : (
              <div style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--tf-color-border)', display: 'grid', gap: '8px' }}>
                <div>
                  <strong>Network (SSID):</strong> {wifi.ssid} ({wifi.security})
                </div>
                <div>
                  <strong>Password:</strong>{' '}
                  <code>{showPass ? wifi.password : '••••••••••••'}</code>
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setShowPass((v) => !v);
                    }}
                  >
                    {showPass ? 'Hide Password' : 'Show Password'}
                  </Button>
                  <Button
                    variant="primary"
                    onClick={() => {
                      if (wifi.password !== null) {
                        void handleCopyWifi(wifi.password);
                      }
                    }}
                  >
                    {copiedPass ? 'Copied!' : 'Copy Password'}
                  </Button>
                </div>
                {wifi.qrPayload !== null ? (
                  <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--tf-color-text-muted)' }}>
                    Join QR Payload: <code>{wifi.qrPayload}</code>
                  </p>
                ) : null}
              </div>
            )}
          </section>
        ) : null}

        {tab === 'rewards' ? (
          <section aria-label="Loyalty Rewards" style={{ display: 'grid', gap: '12px' }}>
            {loyalty === null ? (
              <p>Loading rewards wallet…</p>
            ) : (
              <>
                <div style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--tf-color-border)' }}>
                  <strong>{loyalty.pointsBalance} Points</strong> · Tier: {loyalty.tier.toUpperCase()}
                  {!loyalty.linked ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (emailInput.trim().length > 0) {
                          void onOptInLoyalty(emailInput.trim()).catch((err: unknown) => {
                            setErrMsg(err instanceof Error ? err.message : 'Opt-in failed');
                          });
                        }
                      }}
                      style={{ display: 'flex', gap: '8px', marginTop: '8px' }}
                    >
                      <label htmlFor="loyalty-email-input" style={{ position: 'absolute', left: '-9999px' }}>
                        Email for rewards
                      </label>
                      <input
                        id="loyalty-email-input"
                        type="email"
                        required
                        value={emailInput}
                        onChange={(e) => {
                          setEmailInput(e.target.value);
                        }}
                        placeholder="you@example.com"
                        style={{ flex: 1, padding: '8px', borderRadius: '8px', border: '1px solid var(--tf-color-border)' }}
                      />
                      <Button type="submit" variant="primary">
                        Save +100 Bonus
                      </Button>
                    </form>
                  ) : null}
                </div>

                {redeemMsg !== null ? (
                  <div role="status" style={{ padding: '8px 10px', borderRadius: '8px', backgroundColor: '#dcfce7', color: '#166534' }}>
                    {redeemMsg}
                  </div>
                ) : null}

                <div style={{ display: 'grid', gap: '8px' }}>
                  {loyalty.rewards.map((rw) => (
                    <div
                      key={rw.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '10px',
                        borderRadius: '8px',
                        border: '1px solid var(--tf-color-border)',
                      }}
                    >
                      <div>
                        <strong>{rw.name}</strong>
                        <div style={{ fontSize: '0.8rem', color: 'var(--tf-color-text-muted)' }}>
                          {rw.pointsCost} pts
                        </div>
                      </div>
                      <Button
                        variant="secondary"
                        disabled={!loyalty.linked || loyalty.pointsBalance < rw.pointsCost}
                        onClick={() => {
                          void onRedeemReward(rw.id)
                            .then((res) => {
                              setRedeemMsg(`Redeemed ${res.code} (${res.rewardName})!`);
                            })
                            .catch((err: unknown) => {
                              setErrMsg(err instanceof Error ? err.message : 'Unable to redeem');
                            });
                        }}
                      >
                        Redeem
                      </Button>
                    </div>
                  ))}
                </div>
              </>
            )}

            {onExportPrivacyData !== undefined || onErasePrivacyData !== undefined ? (
              <div style={{ borderTop: '1px solid var(--tf-color-border)', paddingTop: '10px', display: 'grid', gap: '8px' }}>
                <strong style={{ fontSize: '0.85rem' }}>Privacy &amp; Data Controls</strong>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {onExportPrivacyData !== undefined ? (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        void onExportPrivacyData()
                          .then((d) => {
                            setPrivacyStatus(
                              `Exported ${d.orders.length} order(s) for ${d.participant.displayName}.`,
                            );
                          })
                          .catch((err: unknown) => {
                            setErrMsg(err instanceof Error ? err.message : 'Unable to export data');
                          });
                      }}
                    >
                      Download My Data
                    </Button>
                  ) : null}
                  {onErasePrivacyData !== undefined ? (
                    <Button
                      variant="danger"
                      onClick={() => {
                        void onErasePrivacyData()
                          .then(() => {
                            setPrivacyStatus('Personal data anonymized cleanly.');
                          })
                          .catch((err: unknown) => {
                            setErrMsg(err instanceof Error ? err.message : 'Unable to erase data');
                          });
                      }}
                    >
                      Erase Personal Data
                    </Button>
                  ) : null}
                </div>
                {privacyStatus !== null ? (
                  <div role="status" style={{ fontSize: '0.8rem', color: '#166534' }}>
                    {privacyStatus}
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}

        {tab === 'games' ? (
          <section aria-label="Table Games" style={{ display: 'grid', gap: '12px' }}>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {(
                [
                  { id: 'tictactoe', label: 'Tic-Tac-Toe (Solo)' },
                  { id: 'trivia', label: 'Trivia Rush (Solo)' },
                  { id: 'connect4', label: 'Connect 4 (Solo)' },
                  { id: 'memory', label: 'Memory Match (Solo)' },
                ] as const
              ).map((g) => (
                <Button
                  key={g.id}
                  variant="secondary"
                  onClick={() => {
                    void onStartGame(g.id, 'solo');
                  }}
                >
                  {g.label}
                </Button>
              ))}
              <Button
                variant="primary"
                onClick={() => {
                  void onStartGame('tictactoe', 'cross_table');
                }}
              >
                Host Cross-Table Match
              </Button>
            </div>

            {activeRoom !== null && opponentDeadlineIso !== null ? (
              <div
                role="status"
                style={{
                  padding: '8px 10px',
                  borderRadius: '8px',
                  backgroundColor: '#fef3c7',
                  color: '#92400e',
                  fontWeight: 600,
                }}
              >
                Opponent disconnected, {formatCountdownClock(opponentDeadlineIso, nowMs)}
              </div>
            ) : null}

            {activeRoom !== null &&
            (activeRoom.status === 'abandoned' || activeRoom.finishReason === 'abandoned') ? (
              <div
                role="status"
                style={{
                  padding: '8px 10px',
                  borderRadius: '8px',
                  backgroundColor: '#f1f5f9',
                  color: '#334155',
                  fontWeight: 600,
                }}
              >
                Match abandoned — all players disconnected (no rewards)
              </div>
            ) : activeRoom !== null &&
              activeRoom.status === 'finished' &&
              activeRoom.finishReason === 'forfeit' ? (
              <div
                role="status"
                style={{
                  padding: '8px 10px',
                  borderRadius: '8px',
                  backgroundColor: '#dcfce7',
                  color: '#166534',
                  fontWeight: 600,
                }}
              >
                {myParticipantId !== null &&
                activeRoom.players.some(
                  (p) => p.participantId === myParticipantId && p.result === 'win',
                )
                  ? `Opponent forfeited — You win!${
                      activeRoom.pointsAwarded !== undefined && activeRoom.pointsAwarded > 0
                        ? ` (+${activeRoom.pointsAwarded} pts)`
                        : ''
                    }`
                  : 'Forfeit — match finished'}
              </div>
            ) : null}

            {activeRoom !== null && activeRoom.gameType === 'tictactoe' ? (
              <div style={{ display: 'grid', gap: '8px' }}>
                <strong>
                  Tic-Tac-Toe ({activeRoom.status})
                  {activeRoom.pointsAwarded !== undefined && activeRoom.pointsAwarded > 0
                    ? ` · +${activeRoom.pointsAwarded} pts!`
                    : ''}
                </strong>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 64px)', gap: '6px' }}>
                  {(activeRoom.state['board'] as Array<string | null>).map((cell, idx) => (
                    <Button
                      key={idx}
                      variant="secondary"
                      disabled={
                        cell !== null ||
                        activeRoom.status === 'finished' ||
                        activeRoom.status === 'abandoned'
                      }
                      onClick={() => {
                        void onMakeMove(activeRoom.id, { cell: idx });
                      }}
                    >
                      {cell ?? `Play ${idx + 1}`}
                    </Button>
                  ))}
                </div>
              </div>
            ) : null}

            {activeRoom !== null && activeRoom.gameType === 'trivia' ? (
              <div style={{ display: 'grid', gap: '8px' }}>
                <strong>Trivia Rush · Round {(activeRoom.state['currentRound'] as number) + 1}</strong>
                {(() => {
                  const qs = activeRoom.state['questions'] as Array<{
                    prompt: string;
                    options: string[];
                  }>;
                  const q = qs[activeRoom.state['currentRound'] as number];
                  if (q === undefined) {
                    return null;
                  }
                  return (
                    <div style={{ display: 'grid', gap: '6px' }}>
                      <p style={{ margin: 0 }}>{q.prompt}</p>
                      {q.options.map((opt, idx) => (
                        <Button
                          key={opt}
                          variant="secondary"
                          disabled={
                            activeRoom.status === 'finished' || activeRoom.status === 'abandoned'
                          }
                          onClick={() => {
                            void onMakeMove(activeRoom.id, { optionIndex: idx });
                          }}
                        >
                          {opt}
                        </Button>
                      ))}
                    </div>
                  );
                })()}
              </div>
            ) : null}

            {rooms.filter((r) => r.status === 'lobby').length > 0 ? (
              <div style={{ display: 'grid', gap: '6px' }}>
                <strong>Open Lobbies</strong>
                {rooms
                  .filter((r) => r.status === 'lobby')
                  .map((r) => (
                    <Button
                      key={r.id}
                      variant="secondary"
                      onClick={() => {
                        void onJoinGame(r.id);
                      }}
                    >
                      Join {r.gameType} ({r.mode})
                    </Button>
                  ))}
              </div>
            ) : null}

            {leaderboard.length > 0 ? (
              <div style={{ borderTop: '1px solid var(--tf-color-border)', paddingTop: '8px' }}>
                <strong>Today&apos;s Leaderboard</strong>
                <ul style={{ margin: '6px 0 0', paddingLeft: '18px', fontSize: '0.85rem' }}>
                  {leaderboard.slice(0, 5).map((e) => (
                    <li key={e.id}>
                      {e.participantLabel} · {e.gameType} · {e.score} pts
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        ) : null}

        {errMsg !== null ? (
          <div role="alert" style={{ padding: '8px', borderRadius: '8px', backgroundColor: '#fee2e2', color: '#991b1b' }}>
            {errMsg}
          </div>
        ) : null}
      </div>
    </div>
  );
}
