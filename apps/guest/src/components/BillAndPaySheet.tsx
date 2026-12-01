'use client';

import { useMemo, useState } from 'react';
import { computeRoundUpTipMinor, formatMinorCurrency, uuidv7 } from '@tableflow/shared/client';
import type { BillView, PaymentMethodName, SplitMode } from '@tableflow/shared';
import { Button } from '@tableflow/ui';
import type { GuestPaymentIntentResult } from '../lib/guest-api';

interface BillAndPaySheetProps {
  readonly bill: BillView;
  readonly currentParticipantId: string;
  readonly onClose: () => void;
  readonly onToggleClaim: (billLineId: string, action: 'claim' | 'release') => Promise<void>;
  readonly onCreatePaymentIntent: (input: {
    readonly method: PaymentMethodName;
    readonly mode: SplitMode;
    readonly ways?: number;
    readonly lineIds?: readonly string[];
    readonly customAmountMinor?: number;
    readonly tipMinor: number;
    readonly roundUpToMinor?: number;
    readonly billVersion: number;
  }) => Promise<GuestPaymentIntentResult>;
  readonly onCompleteMockPayment: (providerRef: string) => Promise<void>;
}

const METHOD_LABELS: Readonly<Record<PaymentMethodName, string>> = {
  card: 'Card',
  upi: 'UPI / QR',
  apple_pay: 'Apple Pay',
  google_pay: 'Google Pay',
  cash: 'Cash at Table',
  bank_transfer: 'Bank Transfer',
};

export function BillAndPaySheet({
  bill,
  currentParticipantId,
  onClose,
  onToggleClaim,
  onCreatePaymentIntent,
  onCompleteMockPayment,
}: BillAndPaySheetProps) {
  const [mode, setMode] = useState<SplitMode>('pay_all');
  const [ways, setWays] = useState(2);
  const [customAmountRupees, setCustomAmountRupees] = useState('');
  const [selectedTipBps, setSelectedTipBps] = useState<number>(bill.tipDefaultBps);
  const [customTipRupees, setCustomTipRupees] = useState('');
  const [roundUpTip, setRoundUpTip] = useState(false);
  const [method, setMethod] = useState<PaymentMethodName>(() => {
    const first = bill.paymentMethodsEnabled[0];
    if (
      first === 'card' ||
      first === 'upi' ||
      first === 'apple_pay' ||
      first === 'google_pay' ||
      first === 'cash' ||
      first === 'bank_transfer'
    ) {
      return first;
    }
    return 'card';
  });
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [activePayment, setActivePayment] = useState<GuestPaymentIntentResult['payment'] | null>(
    null,
  );

  const syncedActivePayment = useMemo(() => {
    if (activePayment === null) {
      return null;
    }
    const matched = bill.payments.find((p) => p.id === activePayment.id);
    return matched !== undefined
      ? { ...activePayment, status: matched.status }
      : activePayment;
  }, [activePayment, bill.payments]);

  const hasFailedPayment =
    syncedActivePayment?.status === 'failed' ||
    (bill.balanceMinor > 0 && bill.payments.some((p) => p.status === 'failed'));

  const myClaimedIds = useMemo(
    () =>
      bill.lines
        .filter((l) => l.claimedByParticipantId === currentParticipantId && l.isPaid !== true)
        .map((l) => l.id),
    [bill.lines, currentParticipantId],
  );

  const shareMinor = useMemo(() => {
    if (bill.balanceMinor <= 0) {
      return 0;
    }
    if (mode === 'pay_all') {
      return bill.balanceMinor;
    }
    if (mode === 'equal') {
      return Math.ceil(bill.balanceMinor / Math.max(2, ways));
    }
    if (mode === 'by_item') {
      const selected = bill.lines.filter((l) => myClaimedIds.includes(l.id));
      const sum = selected.reduce(
        (acc, l) => acc + l.amountMinor + (l.taxInclusive ? 0 : l.taxMinor),
        0,
      );
      return Math.min(bill.balanceMinor, sum);
    }
    if (mode === 'custom') {
      const parsed = Math.round(Number.parseFloat(customAmountRupees || '0') * 100);
      return Number.isFinite(parsed) && parsed > 0 ? Math.min(bill.balanceMinor, parsed) : 0;
    }
    return bill.balanceMinor;
  }, [bill, customAmountRupees, mode, myClaimedIds, ways]);

  const baseTipMinor = useMemo(() => {
    if (customTipRupees.trim().length > 0) {
      const parsed = Math.round(Number.parseFloat(customTipRupees) * 100);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    }
    return Math.round((shareMinor * selectedTipBps) / 10000);
  }, [customTipRupees, selectedTipBps, shareMinor]);

  const tipMinor = useMemo(
    () =>
      roundUpTip
        ? computeRoundUpTipMinor(shareMinor, baseTipMinor, 1000)
        : baseTipMinor,
    [baseTipMinor, roundUpTip, shareMinor],
  );

  const totalChargeMinor = shareMinor + tipMinor;

  const enabledMethods = bill.paymentMethodsEnabled.filter(
    (m): m is PaymentMethodName => m in METHOD_LABELS,
  );

  const handlePay = async () => {
    if (shareMinor <= 0) {
      setErrMsg(mode === 'by_item' ? 'Claim at least one item first.' : 'Enter a valid amount.');
      return;
    }
    setBusy(true);
    setErrMsg(null);
    try {
      const res = await onCreatePaymentIntent({
        method,
        mode,
        ...(mode === 'equal' ? { ways } : {}),
        ...(mode === 'by_item' ? { lineIds: myClaimedIds } : {}),
        ...(mode === 'custom' ? { customAmountMinor: shareMinor } : {}),
        tipMinor: baseTipMinor,
        ...(roundUpTip ? { roundUpToMinor: 1000 } : {}),
        billVersion: bill.version,
      });
      setActivePayment(res.payment);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to start payment');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="bill-sheet-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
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
          <h2 id="bill-sheet-title" style={{ margin: 0 }}>
            Bill & Split · {bill.tableLabel}
          </h2>
          <Button variant="secondary" onClick={onClose}>
            Close bill
          </Button>
        </div>

        <div
          style={{
            padding: '12px',
            borderRadius: '10px',
            border: '1px solid var(--tf-color-border)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div>
            <div style={{ fontSize: '0.85rem', color: 'var(--tf-color-text-muted)' }}>
              Paid {formatMinorCurrency(bill.paidMinor, bill.currency)} of{' '}
              {formatMinorCurrency(bill.totalMinor, bill.currency)}
            </div>
            <strong style={{ fontSize: '1.15rem' }}>
              Remaining {formatMinorCurrency(bill.balanceMinor, bill.currency)}
            </strong>
          </div>
          <span style={{ fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase' }}>
            {bill.status.replace('_', ' ')} · v{bill.version}
          </span>
        </div>

        {bill.lines.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--tf-color-text-muted)' }}>
            No confirmed items on the bill yet.
          </p>
        ) : (
          <div style={{ display: 'grid', gap: '8px' }}>
            {bill.lines.map((line) => {
              const claimedByMe = line.claimedByParticipantId === currentParticipantId;
              const claimedByOther = line.claimedByParticipantId !== null && !claimedByMe;
              return (
                <div
                  key={line.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '8px 10px',
                    borderRadius: '8px',
                    border: '1px solid var(--tf-color-border)',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>
                      {line.qty}× {line.description}
                    </div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--tf-color-text-muted)' }}>
                      {formatMinorCurrency(
                        line.amountMinor + (line.taxInclusive ? 0 : line.taxMinor),
                        bill.currency,
                      )}
                      {claimedByMe ? ' · Claimed by you' : claimedByOther ? ' · Claimed by tablemate' : ''}
                      {line.isPaid === true ? ' · Paid' : ''}
                    </div>
                  </div>
                  {mode === 'by_item' && bill.balanceMinor > 0 && line.isPaid !== true ? (
                    <Button
                      variant={claimedByMe ? 'primary' : 'secondary'}
                      disabled={claimedByOther}
                      onClick={() => {
                        void onToggleClaim(line.id, claimedByMe ? 'release' : 'claim').catch(
                          (e: unknown) => {
                            setErrMsg(e instanceof Error ? e.message : 'Unable to claim item');
                          },
                        );
                      }}
                    >
                      {claimedByMe ? 'Release' : claimedByOther ? 'Claimed' : 'Claim'}
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        {bill.balanceMinor > 0 ? (
          <>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {(
                [
                  { id: 'pay_all', label: 'Pay All' },
                  { id: 'equal', label: 'Split Equally' },
                  { id: 'by_item', label: 'By Item' },
                  { id: 'custom', label: 'Custom Amount' },
                ] as const
              ).map((m) => (
                <Button
                  key={m.id}
                  variant={mode === m.id ? 'primary' : 'secondary'}
                  onClick={() => {
                    setMode(m.id);
                    setErrMsg(null);
                  }}
                >
                  {m.label}
                </Button>
              ))}
            </div>

            {mode === 'equal' ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <label htmlFor="split-ways-input">Split ways</label>
                <input
                  id="split-ways-input"
                  type="number"
                  min={2}
                  max={20}
                  value={ways}
                  onChange={(e) => {
                    setWays(Math.max(2, Math.min(20, Number(e.target.value) || 2)));
                  }}
                  style={{ width: '72px', padding: '6px', borderRadius: '6px', border: '1px solid var(--tf-color-border)' }}
                />
              </div>
            ) : null}

            {mode === 'custom' ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <label htmlFor="custom-amount-input">Amount ({bill.currency})</label>
                <input
                  id="custom-amount-input"
                  type="number"
                  min={1}
                  step="0.01"
                  value={customAmountRupees}
                  onChange={(e) => {
                    setCustomAmountRupees(e.target.value);
                  }}
                  placeholder="0.00"
                  style={{ width: '110px', padding: '6px', borderRadius: '6px', border: '1px solid var(--tf-color-border)' }}
                />
              </div>
            ) : null}

            <div>
              <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '6px' }}>
                Add Tip
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                <Button
                  variant={selectedTipBps === 0 && customTipRupees === '' ? 'primary' : 'secondary'}
                  onClick={() => {
                    setSelectedTipBps(0);
                    setCustomTipRupees('');
                  }}
                >
                  No Tip
                </Button>
                {bill.tipPresetsBps.map((bps) => (
                  <Button
                    key={bps}
                    variant={selectedTipBps === bps && customTipRupees === '' ? 'primary' : 'secondary'}
                    onClick={() => {
                      setSelectedTipBps(bps);
                      setCustomTipRupees('');
                    }}
                  >
                    {bps / 100}%
                  </Button>
                ))}
                <label htmlFor="custom-tip-input" style={{ position: 'absolute', left: '-9999px' }}>
                  Custom tip amount
                </label>
                <input
                  id="custom-tip-input"
                  type="number"
                  min={0}
                  step="1"
                  value={customTipRupees}
                  onChange={(e) => {
                    setCustomTipRupees(e.target.value);
                  }}
                  placeholder="Custom tip"
                  style={{ width: '96px', padding: '6px', borderRadius: '6px', border: '1px solid var(--tf-color-border)' }}
                />
                <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem' }}>
                  <input
                    type="checkbox"
                    checked={roundUpTip}
                    onChange={(e) => {
                      setRoundUpTip(e.target.checked);
                    }}
                  />
                  Round up
                </label>
              </div>
            </div>

            <div>
              <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '6px' }}>
                Payment Method
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {enabledMethods.map((m) => (
                  <Button
                    key={m}
                    variant={method === m ? 'primary' : 'secondary'}
                    onClick={() => {
                      setMethod(m);
                    }}
                  >
                    {METHOD_LABELS[m]}
                  </Button>
                ))}
              </div>
            </div>

            {hasFailedPayment ? (
              <div role="alert" style={{ padding: '8px 10px', borderRadius: '8px', backgroundColor: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontWeight: 600 }}>
                Payment failed — your claimed items are preserved. Choose another method and retry.
              </div>
            ) : null}

            {errMsg !== null ? (
              <div role="alert" style={{ padding: '8px 10px', borderRadius: '8px', backgroundColor: '#fee2e2', color: '#991b1b' }}>
                {errMsg}
              </div>
            ) : null}

            <Button variant="primary" disabled={busy || shareMinor <= 0} onClick={() => { void handlePay(); }}>
              {busy
                ? 'Starting payment…'
                : `Pay ${formatMinorCurrency(totalChargeMinor, bill.currency)}`}
            </Button>

            {syncedActivePayment !== null && syncedActivePayment.status !== 'failed' ? (
              <div
                role="status"
                style={{
                  padding: '10px',
                  borderRadius: '8px',
                  border: '1px solid var(--tf-color-border)',
                  backgroundColor: '#f0fdf4',
                  display: 'grid',
                  gap: '8px',
                }}
              >
                <div>
                  Payment <strong>{syncedActivePayment.status}</strong> ·{' '}
                  {formatMinorCurrency(syncedActivePayment.amountMinor + syncedActivePayment.tipMinor, bill.currency)}
                </div>
                {syncedActivePayment.status === 'pending' &&
                syncedActivePayment.provider === 'mock' &&
                syncedActivePayment.providerRef !== null ? (
                  <Button
                    variant="primary"
                    onClick={() => {
                      const ref = syncedActivePayment.providerRef;
                      if (ref !== null) {
                        void onCompleteMockPayment(ref).then(() => {
                          setActivePayment(null);
                        });
                      }
                    }}
                  >
                    Confirm Mock {METHOD_LABELS[method]} Checkout ({uuidv7().slice(-4)})
                  </Button>
                ) : syncedActivePayment.status === 'awaiting_cash' ? (
                  <p style={{ margin: 0, fontSize: '0.88rem' }}>
                    A waiter has been notified to collect your cash at the table.
                  </p>
                ) : syncedActivePayment.status === 'awaiting_transfer' &&
                  syncedActivePayment.transferInstructions !== undefined ? (
                  <div style={{ display: 'grid', gap: '4px', fontSize: '0.85rem' }}>
                    <strong>Bank / UPI Transfer Instructions</strong>
                    <span>Account: {syncedActivePayment.transferInstructions.accountName}</span>
                    <span>
                      Details: {syncedActivePayment.transferInstructions.accountNumberOrIban} (
                      {syncedActivePayment.transferInstructions.bankCode})
                    </span>
                    <span>
                      Reference code: <strong>{syncedActivePayment.transferInstructions.referenceCode}</strong>
                    </span>
                    <span>
                      Expires: {new Date(syncedActivePayment.transferInstructions.expiresAt).toLocaleTimeString()}
                    </span>
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        ) : (
          <div
            role="status"
            style={{
              padding: '12px',
              borderRadius: '10px',
              backgroundColor: '#dcfce7',
              color: '#166534',
              fontWeight: 600,
            }}
          >
            Bill settled in full! Thank you for dining with us.
          </div>
        )}
      </div>
    </div>
  );
}
