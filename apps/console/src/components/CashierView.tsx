import { useState } from 'react';
import {
  formatMinorCurrency,
  hasPermission,
  Permission,
  type BillView,
  type CashierReconciliation,
  type Role,
  type StaffReviewAlertView,
} from '@tableflow/shared';
import { Button } from '@tableflow/ui';

export interface CashierBillSummary {
  readonly id: string;
  readonly tableCode: string;
  readonly tableLabel: string;
  readonly currency: string;
  readonly totalMinor: number;
  readonly paidMinor: number;
  readonly balanceMinor: number;
  readonly status: string;
  readonly openCashPendingCount: number;
}

export interface CashierViewProps {
  readonly role: Role;
  readonly bills: readonly CashierBillSummary[];
  readonly selectedBill: BillView | null;
  readonly reviews?: readonly StaffReviewAlertView[];
  readonly reconciliation?: CashierReconciliation | null;
  readonly onSelectBill?: (billId: string) => void;
  readonly onCaptureCash: (paymentId: string, receivedAmountMinor?: number) => void;
  readonly onAdjustBill: (billId: string, kind: 'discount' | 'comp', amountMinor: number, reason: string) => void;
  readonly onRefundPayment: (paymentId: string, amountMinor: number, reason: string) => void;
  readonly onSubmitReconciliation?: (countedCashMinor: number, notes?: string) => void;
}

export function CashierView({
  role,
  bills,
  selectedBill,
  reviews = [],
  reconciliation = null,
  onSelectBill,
  onCaptureCash,
  onAdjustBill,
  onRefundPayment,
  onSubmitReconciliation,
}: CashierViewProps) {
  const [adjKind, setAdjKind] = useState<'discount' | 'comp'>('discount');
  const [adjRupees, setAdjRupees] = useState('50');
  const [adjReason, setAdjReason] = useState('Goodwill discount');
  const [refundReason, setRefundReason] = useState('Item return / kitchen issue');
  const [cashTenderedRupees, setCashTenderedRupees] = useState('');
  const [countedCashRupees, setCountedCashRupees] = useState('');
  const [reconNotes, setReconNotes] = useState('');

  const canDiscount = hasPermission(role, Permission.BILL_DISCOUNT);
  const canComp = hasPermission(role, Permission.BILL_COMP);
  const canTakeCash = hasPermission(role, Permission.PAYMENT_TAKE_CASH);
  const canRefund = hasPermission(role, Permission.PAYMENT_REFUND);
  const canReconcile = hasPermission(role, Permission.REPORTS_VIEW);

  const awaitingCashPayments =
    selectedBill?.payments.filter(
      (p) => p.status === 'awaiting_cash' || p.status === 'awaiting_transfer',
    ) ?? [];
  const capturedPayments =
    selectedBill?.payments.filter(
      (p) => p.status === 'captured' || p.status === 'partially_refunded',
    ) ?? [];

  const totalCashCaptured =
    selectedBill?.payments
      .filter((p) => p.method === 'cash' && (p.status === 'captured' || p.status === 'partially_refunded'))
      .reduce((s, p) => s + p.amountMinor + p.tipMinor - p.refundedMinor, 0) ?? 0;

  return (
    <section aria-label="Cashier Desk" style={{ display: 'grid', gap: '16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h2 style={{ margin: 0 }}>Cashier & Bills</h2>
          <p style={{ margin: '4px 0 0', color: 'var(--tf-color-text-muted)' }}>
            {bills.length} bill(s) · Expected cash drawer:{' '}
            {formatMinorCurrency(totalCashCaptured, selectedBill?.currency ?? 'INR')}
          </p>
        </div>
      </div>

      {bills.length === 0 ? (
        <p>No active or recent bills.</p>
      ) : (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {bills.map((b) => (
            <Button
              key={b.id}
              variant={selectedBill?.id === b.id ? 'primary' : 'secondary'}
              onClick={() => {
                onSelectBill?.(b.id);
              }}
            >
              {b.tableLabel} · Rem {formatMinorCurrency(b.balanceMinor, b.currency)}
              {b.openCashPendingCount > 0 ? ` (${b.openCashPendingCount} cash pending)` : ''}
            </Button>
          ))}
        </div>
      )}

      {selectedBill !== null ? (
        <div
          style={{
            border: '1px solid var(--tf-color-border)',
            borderRadius: '10px',
            padding: '16px',
            display: 'grid',
            gap: '14px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <h3 style={{ margin: 0 }}>{selectedBill.tableLabel} ({selectedBill.tableCode})</h3>
              <span style={{ fontSize: '0.85rem', color: 'var(--tf-color-text-muted)' }}>
                Status: {selectedBill.status.toUpperCase()} · Subtotal{' '}
                {formatMinorCurrency(selectedBill.subtotalMinor, selectedBill.currency)} · Discount{' '}
                {formatMinorCurrency(selectedBill.discountMinor, selectedBill.currency)} · Tax{' '}
                {formatMinorCurrency(selectedBill.taxMinor, selectedBill.currency)}
              </span>
            </div>
            <strong>
              Total {formatMinorCurrency(selectedBill.totalMinor, selectedBill.currency)} · Balance{' '}
              {formatMinorCurrency(selectedBill.balanceMinor, selectedBill.currency)}
            </strong>
          </div>

          {awaitingCashPayments.length > 0 ? (
            <div style={{ display: 'grid', gap: '8px' }}>
              <h4 style={{ margin: 0 }}>Awaiting Cash / Transfer Confirmation</h4>
              {awaitingCashPayments.map((p) => {
                const dueMinor = p.amountMinor + p.tipMinor;
                const parsedTenderMinor =
                  cashTenderedRupees.trim().length > 0 && Number.isFinite(Number(cashTenderedRupees))
                    ? Math.round(Number(cashTenderedRupees) * 100)
                    : undefined;
                const previewChangeMinor =
                  parsedTenderMinor !== undefined ? Math.max(0, parsedTenderMinor - dueMinor) : 0;
                return (
                  <div
                    key={p.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '8px',
                      flexWrap: 'wrap',
                      padding: '8px 10px',
                      borderRadius: '8px',
                      backgroundColor: '#fef3c7',
                      color: '#92400e',
                    }}
                  >
                    <span>
                      {p.method.toUpperCase()} · {formatMinorCurrency(dueMinor, selectedBill.currency)}
                      {previewChangeMinor > 0
                        ? ` · Change due ${formatMinorCurrency(previewChangeMinor, selectedBill.currency)}`
                        : ''}
                    </span>
                    {canTakeCash ? (
                      <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                        {p.method === 'cash' ? (
                          <input
                            aria-label="Tendered cash"
                            type="number"
                            min={1}
                            step="1"
                            placeholder="Tendered"
                            value={cashTenderedRupees}
                            onChange={(e) => {
                              setCashTenderedRupees(e.target.value);
                            }}
                            style={{ width: '96px', padding: '4px 6px', borderRadius: '6px', border: '1px solid #d97706' }}
                          />
                        ) : null}
                        <Button
                          variant="primary"
                          onClick={() => {
                            onCaptureCash(p.id, parsedTenderMinor);
                          }}
                        >
                          Confirm Cash Collected
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          {selectedBill.lastCashCapture !== undefined ? (
            <div
              role="status"
              style={{ padding: '8px 10px', borderRadius: '8px', backgroundColor: '#dcfce7', color: '#166534', fontSize: '0.88rem' }}
            >
              Cash collected: {formatMinorCurrency(selectedBill.lastCashCapture.receivedMinor, selectedBill.currency)}
              {selectedBill.lastCashCapture.changeMinor > 0
                ? ` · Change due: ${formatMinorCurrency(selectedBill.lastCashCapture.changeMinor, selectedBill.currency)}`
                : ''}
              {selectedBill.lastCashCapture.shortPayMinor > 0
                ? ` · Short-pay balance remaining: ${formatMinorCurrency(selectedBill.lastCashCapture.shortPayMinor, selectedBill.currency)}`
                : ''}
            </div>
          ) : null}

          {(canDiscount || canComp) && selectedBill.balanceMinor > 0 ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const minor = Math.round(Number.parseFloat(adjRupees || '0') * 100);
                if (minor > 0 && adjReason.trim().length > 0) {
                  onAdjustBill(selectedBill.id, adjKind, minor, adjReason.trim());
                }
              }}
              style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}
            >
              <label htmlFor="cashier-adj-kind">Adjustment</label>
              <select
                id="cashier-adj-kind"
                value={adjKind}
                onChange={(e) => {
                  setAdjKind(e.target.value === 'comp' ? 'comp' : 'discount');
                }}
                style={{ padding: '6px', borderRadius: '6px', border: '1px solid var(--tf-color-border)' }}
              >
                {canDiscount ? <option value="discount">Discount</option> : null}
                {canComp ? <option value="comp">Comp (Manager)</option> : null}
              </select>
              <label htmlFor="cashier-adj-amount">Amount ({selectedBill.currency})</label>
              <input
                id="cashier-adj-amount"
                type="number"
                min={1}
                step="1"
                value={adjRupees}
                onChange={(e) => {
                  setAdjRupees(e.target.value);
                }}
                style={{ width: '90px', padding: '6px', borderRadius: '6px', border: '1px solid var(--tf-color-border)' }}
              />
              <label htmlFor="cashier-adj-reason">Reason</label>
              <input
                id="cashier-adj-reason"
                type="text"
                value={adjReason}
                onChange={(e) => {
                  setAdjReason(e.target.value);
                }}
                style={{ minWidth: '180px', padding: '6px', borderRadius: '6px', border: '1px solid var(--tf-color-border)' }}
              />
              <Button type="submit" variant="secondary">
                Apply Adjustment
              </Button>
            </form>
          ) : null}

          {capturedPayments.length > 0 ? (
            <div style={{ display: 'grid', gap: '8px' }}>
              <h4 style={{ margin: 0 }}>Captured Payments</h4>
              {canRefund ? (
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <label htmlFor="cashier-refund-reason">Refund reason</label>
                  <input
                    id="cashier-refund-reason"
                    type="text"
                    value={refundReason}
                    onChange={(e) => {
                      setRefundReason(e.target.value);
                    }}
                    style={{ minWidth: '220px', padding: '6px', borderRadius: '6px', border: '1px solid var(--tf-color-border)' }}
                  />
                </div>
              ) : null}
              {capturedPayments.map((p) => {
                const refundable = p.amountMinor + p.tipMinor - p.refundedMinor;
                return (
                  <div
                    key={p.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '8px 10px',
                      borderRadius: '8px',
                      border: '1px solid var(--tf-color-border)',
                    }}
                  >
                    <span>
                      {p.method.toUpperCase()} ({p.provider}) · Paid{' '}
                      {formatMinorCurrency(p.amountMinor + p.tipMinor, selectedBill.currency)}
                      {p.refundedMinor > 0
                        ? ` · Refunded ${formatMinorCurrency(p.refundedMinor, selectedBill.currency)}`
                        : ''}
                    </span>
                    {canRefund && refundable > 0 ? (
                      <Button
                        variant="danger"
                        onClick={() => {
                          onRefundPayment(p.id, refundable, refundReason.trim() || 'Manager refund');
                        }}
                      >
                        Refund Full ({formatMinorCurrency(refundable, selectedBill.currency)})
                      </Button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {reviews.length > 0 ? (
        <section
          aria-label="Guest Reviews & Urgent Alerts"
          style={{
            border: '1px solid var(--tf-color-border)',
            borderRadius: '10px',
            padding: '16px',
            display: 'grid',
            gap: '10px',
          }}
        >
          <h3 style={{ margin: 0 }}>
            Guest Reviews & Manager Alerts ({reviews.filter((r) => r.urgent).length} urgent)
          </h3>
          {reviews.map((rev) => (
            <article
              key={rev.id}
              style={{
                padding: '10px',
                borderRadius: '8px',
                border: rev.urgent ? '2px solid #dc2626' : '1px solid var(--tf-color-border)',
                backgroundColor: rev.urgent ? '#fef2f2' : 'var(--tf-color-surface-alt)',
                color: '#0f172a',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong>
                  {rev.tableLabel} ({rev.tableCode}) · {rev.rating}/5 ★
                </strong>
                {rev.urgent ? (
                  <span style={{ fontWeight: 700, color: '#dc2626', fontSize: '0.8rem' }}>
                    URGENT · CAN WE MAKE IT RIGHT?
                  </span>
                ) : null}
              </div>
              {rev.comment !== null ? <p style={{ margin: '4px 0 0' }}>{rev.comment}</p> : null}
              {rev.privateFeedback.map((fb) => (
                <p key={fb.id} style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
                  Private [{fb.category}]: {fb.message}
                </p>
              ))}
            </article>
          ))}
        </section>
      ) : null}

      {canReconcile && onSubmitReconciliation !== undefined ? (
        <section
          aria-label="End-of-Day Cash Reconciliation"
          style={{
            border: '1px solid var(--tf-color-border)',
            borderRadius: '10px',
            padding: '16px',
            display: 'grid',
            gap: '10px',
            maxWidth: '560px',
          }}
        >
          <h3 style={{ margin: 0 }}>End-of-Day Cash Reconciliation</h3>
          <div style={{ fontSize: '0.9rem' }}>
            Expected cash drawer:{' '}
            <strong>
              {formatMinorCurrency(reconciliation?.expectedCashMinor ?? totalCashCaptured, selectedBill?.currency ?? 'INR')}
            </strong>
            {reconciliation !== null ? (
              <span>
                {' '}· Open cash pending:{' '}
                {formatMinorCurrency(reconciliation.openCashPendingMinor, selectedBill?.currency ?? 'INR')}
              </span>
            ) : null}
          </div>
          {reconciliation?.latestReconciliation != null ? (
            <div role="status" style={{ fontSize: '0.85rem', color: 'var(--tf-color-text-muted)' }}>
              Last count variance:{' '}
              <strong>
                {reconciliation.latestReconciliation.varianceMinor >= 0 ? '+' : ''}
                {formatMinorCurrency(reconciliation.latestReconciliation.varianceMinor, selectedBill?.currency ?? 'INR')}
              </strong>
            </div>
          ) : null}
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <label htmlFor="cash-counted-rupees" style={{ position: 'absolute', left: '-9999px' }}>
              Counted cash in rupees
            </label>
            <input
              id="cash-counted-rupees"
              type="number"
              min={0}
              step="0.01"
              placeholder="Counted cash (₹)"
              value={countedCashRupees}
              onChange={(e) => {
                setCountedCashRupees(e.target.value);
              }}
              style={{ minHeight: '44px', padding: '0 10px', width: '160px', borderRadius: '8px', border: '1px solid var(--tf-color-border)' }}
            />
            <label htmlFor="cash-recon-notes" style={{ position: 'absolute', left: '-9999px' }}>
              Reconciliation notes
            </label>
            <input
              id="cash-recon-notes"
              type="text"
              placeholder="Shift notes…"
              value={reconNotes}
              onChange={(e) => {
                setReconNotes(e.target.value);
              }}
              style={{ minHeight: '44px', padding: '0 10px', width: '180px', borderRadius: '8px', border: '1px solid var(--tf-color-border)' }}
            />
            <Button
              variant="primary"
              onClick={() => {
                const parsedRupees = Number(countedCashRupees);
                if (!Number.isFinite(parsedRupees) || parsedRupees < 0) {
                  return;
                }
                onSubmitReconciliation(Math.round(parsedRupees * 100), reconNotes.trim() || undefined);
              }}
            >
              Submit EOD Cash Count
            </Button>
          </div>
        </section>
      ) : null}
    </section>
  );
}
