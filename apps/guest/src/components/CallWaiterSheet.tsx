'use client';

import { useState } from 'react';
import type { ServiceRequestType } from '@tableflow/shared';
import { Button } from '@tableflow/ui';

const HELP_OPTIONS: ReadonlyArray<{ readonly type: ServiceRequestType; readonly label: string }> = [
  { type: 'water', label: 'Water Refill' },
  { type: 'cutlery', label: 'Extra Cutlery' },
  { type: 'napkins', label: 'Napkins' },
  { type: 'bill_help', label: 'Help with Bill' },
  { type: 'allergen_help', label: 'Severe Allergy Assist' },
  { type: 'manager', label: 'Speak to Manager' },
  { type: 'call_waiter', label: 'General Server Call' },
];

export function CallWaiterSheet({
  activeStatusMsg,
  onSend,
  onClose,
}: {
  readonly activeStatusMsg: string | null;
  readonly onSend: (type: ServiceRequestType, note: string | null) => Promise<void>;
  readonly onClose: () => void;
}) {
  const [selectedType, setSelectedType] = useState<ServiceRequestType>('water');
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    setErrMsg(null);
    try {
      await onSend(selectedType, note.trim().length > 0 ? note.trim() : null);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to send assistance request');
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="call-waiter-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 55,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'flex-end',
      }}
    >
      <form
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        style={{
          width: '100%',
          maxWidth: '520px',
          backgroundColor: 'var(--tf-color-surface)',
          borderTopLeftRadius: '16px',
          borderTopRightRadius: '16px',
          padding: '20px',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 id="call-waiter-title" style={{ margin: 0 }}>
            Request Table Assistance
          </h2>
          <Button variant="secondary" onClick={onClose} aria-label="Close assistance sheet">
            ✕
          </Button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '14px' }}>
          {HELP_OPTIONS.map((opt) => (
            <Button
              key={opt.type}
              variant={selectedType === opt.type ? 'primary' : 'secondary'}
              aria-pressed={selectedType === opt.type}
              onClick={() => {
                setSelectedType(opt.type);
              }}
            >
              {opt.label}
            </Button>
          ))}
        </div>

        <div style={{ marginTop: '12px' }}>
          <label htmlFor="waiter-note" style={{ display: 'block', fontWeight: 600, marginBottom: '6px' }}>
            Optional note for your server
          </label>
          <input
            id="waiter-note"
            type="text"
            maxLength={200}
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
            }}
            placeholder="e.g. Chilled water without ice…"
            style={{
              width: '100%',
              boxSizing: 'border-box',
              minHeight: '44px',
              padding: '0 10px',
              borderRadius: '8px',
              border: '1px solid var(--tf-color-border)',
            }}
          />
        </div>

        {activeStatusMsg !== null ? (
          <p role="status" style={{ color: '#15803d', fontWeight: 600, marginTop: '10px' }}>
            {activeStatusMsg}
          </p>
        ) : null}

        {errMsg !== null ? (
          <p role="alert" style={{ color: '#b91c1c', fontWeight: 600, marginTop: '10px' }}>
            {errMsg}
          </p>
        ) : null}

        <div style={{ marginTop: '16px' }}>
          <Button type="submit" variant="primary" loading={sending} style={{ width: '100%' }}>
            Notify Server
          </Button>
        </div>
      </form>
    </div>
  );
}
