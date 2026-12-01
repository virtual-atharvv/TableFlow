import { useEffect, useState } from 'react';
import {
  computeKdsTimerState,
  DEFAULT_KDS_THRESHOLDS,
  hasPermission,
  Permission,
  type KdsThresholdConfig,
  type KdsTicketView,
  type Role,
} from '@tableflow/shared';
import { Button } from '@tableflow/ui';

export interface KdsStationView {
  readonly id: string;
  readonly name: string;
  readonly color: string;
}

export interface KdsBoardProps {
  readonly role: Role;
  readonly tickets: readonly KdsTicketView[];
  readonly stations: readonly KdsStationView[];
  readonly thresholds?: KdsThresholdConfig | undefined;
  readonly nowMs?: number | undefined;
  readonly onStartPreparing: (orderItemId: string) => void;
  readonly onBump: (orderItemId: string) => void;
  readonly onRecall: (orderItemId: string) => void;
  readonly onServe: (orderItemId: string) => void;
  readonly onMark86?: (itemId: string) => void;
}

const URGENCY_COLORS: Readonly<Record<'normal' | 'warn' | 'urgent' | 'overdue', string>> = {
  normal: '#16a34a',
  warn: '#d97706',
  urgent: '#dc2626',
  overdue: '#991b1b',
};

export function KdsBoard({
  role,
  tickets,
  stations,
  thresholds = DEFAULT_KDS_THRESHOLDS,
  nowMs: propNowMs,
  onStartPreparing,
  onBump,
  onRecall,
  onServe,
  onMark86,
}: KdsBoardProps) {
  const [selectedStationId, setSelectedStationId] = useState<string>('expo');
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [liveNowMs, setLiveNowMs] = useState<number>(() => propNowMs ?? Date.now());

  useEffect(() => {
    if (propNowMs !== undefined) {
      setLiveNowMs(propNowMs);
      return undefined;
    }
    const timer = setInterval(() => {
      setLiveNowMs(Date.now());
    }, 5000);
    return () => {
      clearInterval(timer);
    };
  }, [propNowMs]);

  const toggleWakeLock = async () => {
    const nav = navigator as unknown as {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (nav.wakeLock === undefined) {
      setWakeLockActive((v) => !v);
      return;
    }
    try {
      await nav.wakeLock.request('screen');
      setWakeLockActive(true);
    } catch {
      setWakeLockActive(false);
    }
  };

  const canBump = hasPermission(role, Permission.ITEM_BUMP);
  const canServe = hasPermission(role, Permission.ITEM_SERVE);
  const can86 = hasPermission(role, Permission.ITEM_86);

  const visibleTickets = tickets
    .map((t) => ({
      ...t,
      items:
        selectedStationId === 'expo'
          ? t.items
          : t.items.filter((i) => i.stationId === selectedStationId),
    }))
    .filter((t) => t.items.length > 0);

  return (
    <section
      aria-label="Kitchen Display System"
      style={{
        backgroundColor: '#0f172a',
        color: '#f8fafc',
        borderRadius: '14px',
        padding: '16px',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
          flexWrap: 'wrap',
          marginBottom: '16px',
        }}
      >
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <Button
            variant={selectedStationId === 'expo' ? 'primary' : 'secondary'}
            onClick={() => {
              setSelectedStationId('expo');
            }}
          >
            Expo (All Stations)
          </Button>
          {stations.map((st) => (
            <Button
              key={st.id}
              variant={selectedStationId === st.id ? 'primary' : 'secondary'}
              onClick={() => {
                setSelectedStationId(st.id);
              }}
            >
              {st.name}
            </Button>
          ))}
        </div>

        <Button
          variant="secondary"
          aria-pressed={wakeLockActive}
          onClick={() => {
            void toggleWakeLock();
          }}
        >
          {wakeLockActive ? 'Screen Awake: ON' : 'Keep Screen Awake'}
        </Button>
      </div>

      {visibleTickets.length === 0 ? (
        <p style={{ color: '#cbd5e1' }}>No active kitchen tickets.</p>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
            gap: '14px',
          }}
        >
          {visibleTickets.map((ticket) => {
            const maxTarget = Math.max(...ticket.items.map((i) => i.prepTargetS), 300);
            const timer =
              ticket.earliestFiredAt !== null
                ? computeKdsTimerState(ticket.earliestFiredAt, maxTarget, liveNowMs, thresholds)
                : { elapsedS: 0, pct: 0, urgency: 'normal' as const, shouldChime: false };

            return (
              <article
                key={ticket.orderId}
                style={{
                  backgroundColor: '#1e293b',
                  border: `3px solid ${URGENCY_COLORS[timer.urgency]}`,
                  borderRadius: '12px',
                  padding: '14px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '8px',
                  }}
                >
                  <div>
                    <strong style={{ fontSize: '1.15rem' }}>
                      {ticket.orderNumber} · {ticket.tableCode}
                    </strong>
                    <div style={{ fontSize: '0.82rem', color: '#cbd5e1' }}>
                      Round {ticket.roundNo} · {ticket.tableLabel}
                    </div>
                  </div>
                  <span
                    style={{
                      padding: '4px 10px',
                      borderRadius: '999px',
                      backgroundColor: URGENCY_COLORS[timer.urgency],
                      color: '#ffffff',
                      fontWeight: 700,
                      fontSize: '0.85rem',
                    }}
                  >
                    {Math.floor(timer.elapsedS / 60)}m {String(timer.elapsedS % 60).padStart(2, '0')}s
                    {timer.urgency === 'overdue' ? ' · OVERDUE' : ''}
                  </span>
                </div>

                {ticket.allergens.length > 0 || (ticket.tableNote ?? '').length > 0 ? (
                  <div
                    role="alert"
                    style={{
                      padding: '6px 10px',
                      marginBottom: '10px',
                      borderRadius: '8px',
                      backgroundColor: '#7f1d1d',
                      color: '#fee2e2',
                      fontWeight: 700,
                      fontSize: '0.85rem',
                    }}
                  >
                    {ticket.allergens.length > 0
                      ? `ALLERGY ALERT: ${ticket.allergens.join(', ').toUpperCase()}`
                      : ''}
                    {ticket.allergens.length > 0 && (ticket.tableNote ?? '').length > 0 ? ' · ' : ''}
                    {(ticket.tableNote ?? '').length > 0 ? `TABLE NOTE: ${ticket.tableNote}` : ''}
                  </div>
                ) : null}

                <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '10px' }}>
                  {ticket.items.map((item) => (
                    <li
                      key={item.id}
                      style={{
                        padding: '10px',
                        borderRadius: '8px',
                        backgroundColor: '#0f172a',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '6px' }}>
                        <span>
                          <strong>
                            {item.qty}× {item.name}
                          </strong>
                          {item.variantName !== null ? ` (${item.variantName})` : ''}
                        </span>
                        <span style={{ fontSize: '0.8rem', color: '#94a3b8' }}>
                          {item.stationName ?? 'Expo'} · {item.status.toUpperCase()}
                        </span>
                      </div>

                      {item.modifiers.length > 0 ? (
                        <div style={{ fontSize: '0.82rem', color: '#fde68a', marginTop: '4px' }}>
                          + {item.modifiers.join(', ')}
                        </div>
                      ) : null}

                      {item.notes !== null ? (
                        <div style={{ fontSize: '0.82rem', color: '#fca5a5', marginTop: '4px' }}>
                          Note: {item.notes}
                        </div>
                      ) : null}

                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '8px' }}>
                        {canBump && item.status === 'fired' ? (
                          <Button
                            variant="secondary"
                            onClick={() => {
                              onStartPreparing(item.id);
                            }}
                          >
                            Start
                          </Button>
                        ) : null}

                        {canBump && (item.status === 'fired' || item.status === 'preparing') ? (
                          <Button
                            variant="primary"
                            aria-label={`Bump ${item.name}`}
                            onClick={() => {
                              onBump(item.id);
                            }}
                          >
                            Bump Ready
                          </Button>
                        ) : null}

                        {canBump && item.status === 'ready' ? (
                          <Button
                            variant="secondary"
                            aria-label={`Recall ${item.name}`}
                            onClick={() => {
                              onRecall(item.id);
                            }}
                          >
                            Recall / Undo
                          </Button>
                        ) : null}

                        {canServe && item.status === 'ready' ? (
                          <Button
                            variant="primary"
                            aria-label={`Serve ${item.name}`}
                            onClick={() => {
                              onServe(item.id);
                            }}
                          >
                            Serve
                          </Button>
                        ) : null}

                        {can86 && onMark86 !== undefined ? (
                          <Button
                            variant="danger"
                            aria-label={`86 ${item.name}`}
                            onClick={() => {
                              onMark86(item.itemId);
                            }}
                          >
                            86
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
