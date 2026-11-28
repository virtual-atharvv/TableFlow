import { useState } from 'react';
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
  onMoveTable,
  onRotateQr,
  onOpenQrSheet,
}: {
  readonly tables: readonly FloorTableView[];
  readonly onMoveTable: (tableId: string, x: number, y: number) => Promise<void> | void;
  readonly onRotateQr: (tableId: string) => Promise<void> | void;
  readonly onOpenQrSheet?: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(tables[0]?.id ?? null);
  const selected = tables.find((t) => t.id === selectedId) ?? null;

  return (
    <section aria-label="Floor editor and QR manager" style={{ display: 'grid', gap: '16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <p style={{ margin: 0 }}>Click a table to adjust coordinates or rotate its QR signing key.</p>
        <Button variant="secondary" onClick={() => onOpenQrSheet?.()}>
          Download Printable QR Sheet
        </Button>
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
            {selected.label} ({selected.code}) · QR v{selected.qrKeyVersion ?? 1}
          </strong>
          <Button
            variant="secondary"
            onClick={() => {
              void onMoveTable(selected.id, selected.x + 20, selected.y);
            }}
          >
            Nudge Right (+20px)
          </Button>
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
    </section>
  );
}
