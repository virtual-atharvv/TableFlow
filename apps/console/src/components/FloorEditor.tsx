import { useState } from 'react';
import type { ServiceRequestView } from '@tableflow/shared';
import { Button } from '@tableflow/ui';

export interface FloorTableView {
  readonly id: string;
  readonly code: string;
  readonly label: string;
  readonly seats: number;
  readonly shape: 'rect' | 'round';
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly status: string;
  readonly qrKeyVersion: number | null;
  readonly openRequestsCount?: number | undefined;
  readonly hasEscalatedRequest?: boolean | undefined;
}

const STATUS_COLORS: Readonly<Record<string, string>> = {
  free: '#e2e8f0',
  occupied: '#fde68a',
  needs_help: '#fecaca',
  paying: '#bfdbfe',
  dirty: '#fed7aa',
  blocked: '#cbd5e1',
};

export function FloorEditor({
  tables,
  requests = [],
  onMoveTable,
  onRotateQr,
  onOpenQrSheet,
  onOpenQrPdfSheet,
  onAckRequest,
  onResolveRequest,
  onUpdateTableStatus,
}: {
  readonly tables: readonly FloorTableView[];
  readonly requests?: readonly ServiceRequestView[];
  readonly onMoveTable: (tableId: string, x: number, y: number) => Promise<void> | void;
  readonly onRotateQr: (tableId: string) => Promise<void> | void;
  readonly onOpenQrSheet?: () => void;
  readonly onOpenQrPdfSheet?: () => void;
  readonly onAckRequest?: (requestId: string) => void;
  readonly onResolveRequest?: (requestId: string) => void;
  readonly onUpdateTableStatus?: (tableId: string, status: string) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(tables[0]?.id ?? null);
  const selected = tables.find((t) => t.id === selectedId) ?? null;

  return (
    <section aria-label="Floor editor and QR manager" style={{ display: 'grid', gap: '16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <p style={{ margin: 0 }}>Click a table to adjust coordinates or rotate its QR signing key.</p>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <Button variant="secondary" onClick={() => onOpenQrSheet?.()}>
            Download Printable QR Sheet
          </Button>
          {onOpenQrPdfSheet !== undefined ? (
            <Button variant="secondary" onClick={() => { onOpenQrPdfSheet(); }}>
              Download QR PDF Sheet
            </Button>
          ) : null}
        </div>
      </div>

      <svg
        role="img"
        aria-label="Interactive restaurant floor map"
        viewBox="0 0 1000 560"
        style={{
          width: '100%',
          maxWidth: '960px',
          border: '1px solid var(--tf-color-border)',
          borderRadius: '12px',
          backgroundColor: 'var(--tf-color-surface-alt)',
        }}
      >
        {tables.map((tbl) => {
          const fill = STATUS_COLORS[tbl.status] ?? '#e2e8f0';
          const isSelected = tbl.id === selectedId;
          return (
            <g
              key={tbl.id}
              data-table-code={tbl.code}
              data-pulse={tbl.status === 'needs_help' || (tbl.openRequestsCount ?? 0) > 0 ? 'true' : undefined}
              onClick={() => {
                setSelectedId(tbl.id);
              }}
              style={{ cursor: 'pointer' }}
            >
              {tbl.shape === 'round' ? (
                <ellipse
                  cx={tbl.x + tbl.w / 2}
                  cy={tbl.y + tbl.h / 2}
                  rx={tbl.w / 2}
                  ry={tbl.h / 2}
                  fill={fill}
                  stroke={isSelected ? '#b45309' : '#334155'}
                  strokeWidth={isSelected ? 4 : 2}
                />
              ) : (
                <rect
                  x={tbl.x}
                  y={tbl.y}
                  width={tbl.w}
                  height={tbl.h}
                  rx={10}
                  fill={fill}
                  stroke={isSelected ? '#b45309' : '#334155'}
                  strokeWidth={isSelected ? 4 : 2}
                />
              )}
              <text
                x={tbl.x + tbl.w / 2}
                y={tbl.y + tbl.h / 2}
                textAnchor="middle"
                dominantBaseline="central"
                fill="#0f172a"
                fontWeight="700"
                fontSize="16"
              >
                {tbl.code} ({tbl.seats})
              </text>
              {tbl.status === 'needs_help' || (tbl.openRequestsCount ?? 0) > 0 ? (
                <>
                  <rect
                    x={tbl.x - 4}
                    y={tbl.y - 4}
                    width={tbl.w + 8}
                    height={tbl.h + 8}
                    rx={12}
                    fill="none"
                    stroke="#dc2626"
                    strokeWidth={3}
                  >
                    <animate attributeName="opacity" values="1;0.25;1" dur="1.2s" repeatCount="indefinite" />
                  </rect>
                  <text
                    x={tbl.x + tbl.w / 2}
                    y={tbl.y + tbl.h - 10}
                    textAnchor="middle"
                    fill="#991b1b"
                    fontWeight="700"
                    fontSize="12"
                  >
                    {tbl.hasEscalatedRequest === true ? 'ESCALATED' : 'HELP'}
                  </text>
                </>
              ) : null}
            </g>
          );
        })}
      </svg>

      {selected !== null && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '10px',
            alignItems: 'center',
            padding: '12px',
            border: '1px solid var(--tf-color-border)',
            borderRadius: '10px',
          }}
        >
          <strong>
            {selected.label} ({selected.code}) · {selected.status.toUpperCase()} · QR v
            {selected.qrKeyVersion ?? 1}
          </strong>
          <Button
            variant="secondary"
            onClick={() => {
              void onMoveTable(selected.id, selected.x + 20, selected.y);
            }}
          >
            Nudge Right (+20px)
          </Button>
          {onUpdateTableStatus !== undefined && selected.status === 'dirty' ? (
            <Button
              variant="primary"
              onClick={() => {
                onUpdateTableStatus(selected.id, 'free');
              }}
            >
              Mark Clean (Free)
            </Button>
          ) : null}
          <Button
            variant="danger"
            onClick={() => {
              void onRotateQr(selected.id);
            }}
          >
            Rotate QR Key
          </Button>
        </div>
      )}

      {requests.length > 0 ? (
        <div
          aria-label="Active assistance calls"
          style={{
            padding: '12px',
            border: '1px solid #fecaca',
            borderRadius: '10px',
            backgroundColor: '#fef2f2',
            display: 'grid',
            gap: '8px',
          }}
        >
          <strong>Active Assistance Requests ({requests.length})</strong>
          {requests.map((req) => (
            <div
              key={req.id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
                flexWrap: 'wrap',
                padding: '8px',
                backgroundColor: '#ffffff',
                borderRadius: '8px',
              }}
            >
              <div>
                <strong>
                  {req.tableCode} · {req.type.replaceAll('_', ' ').toUpperCase()}
                </strong>{' '}
                <span>
                  ({req.status.toUpperCase()} · {req.ageSeconds}s)
                </span>
                {req.note !== null ? (
                  <div style={{ fontSize: '0.85rem', color: '#475569' }}>{req.note}</div>
                ) : null}
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                {req.status === 'open' || req.status === 'escalated' ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      onAckRequest?.(req.id);
                    }}
                  >
                    Acknowledge
                  </Button>
                ) : null}
                {req.status !== 'resolved' ? (
                  <Button
                    variant="primary"
                    onClick={() => {
                      onResolveRequest?.(req.id);
                    }}
                  >
                    Resolve
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
