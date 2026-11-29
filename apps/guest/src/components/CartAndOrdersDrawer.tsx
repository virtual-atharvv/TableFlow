'use client';

import { useState } from 'react';
import { formatMinorCurrency, translate } from '@tableflow/shared/client';
import type { OrderSummary, PublicMenuItem } from '@tableflow/shared';
import { Button } from '@tableflow/ui';
import type { ApiErrorPayload, GuestCartState } from '../lib/guest-api';

interface CartAndOrdersDrawerProps {
  readonly cart: GuestCartState;
  readonly locale: string;
  readonly allMenuItems?: readonly PublicMenuItem[];
  readonly submitError: ApiErrorPayload | null;
  readonly onClose: () => void;
  readonly onUpdateQty: (cartItemId: string, itemId: string, variantId: string | null, modifierIds: readonly string[], qty: number, notes: string | null) => Promise<void>;
  readonly onRemoveItem: (cartItemId: string) => Promise<void>;
  readonly onSubmitOrder: (ageConfirmed: boolean) => Promise<void>;
  readonly onRemoveUnavailableAndRetry: (unavailableIds: readonly string[], ageConfirmed: boolean) => Promise<void>;
  readonly onCancelOrder: (orderId: string) => Promise<void>;
  readonly onSelectAlternative?: (item: PublicMenuItem) => void;
}

const ORDER_STEPS = ['submitted', 'confirmed', 'in_progress', 'ready', 'completed'] as const;

export function CartAndOrdersDrawer({
  cart,
  locale,
  allMenuItems = [],
  submitError,
  onClose,
  onUpdateQty,
  onRemoveItem,
  onSubmitOrder,
  onRemoveUnavailableAndRetry,
  onCancelOrder,
  onSelectAlternative,
}: CartAndOrdersDrawerProps) {
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const unavailableIds = submitError?.details?.unavailableCartItemIds ?? [];

  const handlePlaceOrder = async () => {
    setBusy(true);
    setActionMsg(null);
    try {
      await onSubmitOrder(ageConfirmed);
      setActionMsg('Order sent to staff!');
    } finally {
      setBusy(false);
    }
  };

  const handlePartialFix = async () => {
    if (unavailableIds.length === 0) {
      return;
    }
    setBusy(true);
    try {
      await onRemoveUnavailableAndRetry(unavailableIds, ageConfirmed);
    } finally {
      setBusy(false);
    }
  };

  const renderOrderStepper = (order: OrderSummary) => {
    const activeIdx = ORDER_STEPS.indexOf(
      order.status as (typeof ORDER_STEPS)[number],
    );
    return (
      <div
        key={order.id}
        style={{
          padding: '12px',
          borderRadius: '10px',
          border: '1px solid var(--tf-color-border)',
          marginBottom: '10px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong>
            {order.number} · Round {order.roundNo}
          </strong>
          <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>
            {order.status === 'cancelled' || order.status === 'rejected'
              ? order.status.toUpperCase()
              : translate(locale, `order.status.${order.status}`)}
          </span>
        </div>

        {activeIdx >= 0 ? (
          <div
            role="progressbar"
            aria-valuenow={activeIdx + 1}
            aria-valuemin={1}
            aria-valuemax={ORDER_STEPS.length}
            aria-label={`Order ${order.number} progress`}
            style={{ display: 'flex', gap: '4px', marginTop: '8px' }}
          >
            {ORDER_STEPS.map((step, idx) => (
              <div
                key={step}
                style={{
                  flex: 1,
                  height: '6px',
                  borderRadius: '999px',
                  backgroundColor:
                    idx <= activeIdx ? 'var(--tf-color-primary, #b45309)' : '#e2e8f0',
                }}
              />
            ))}
          </div>
        ) : null}

        {order.rejectedReason !== null ? (
          <div style={{ marginTop: '6px' }}>
            <p style={{ margin: 0, fontSize: '0.85rem', color: '#b91c1c', fontWeight: 600 }}>
              Reason: {order.rejectedReason}
            </p>
            {(() => {
              const rejectedItemIds = new Set(order.items.map((it) => it.itemId));
              const alternatives = allMenuItems
                .filter((m) => m.isAvailable && !rejectedItemIds.has(m.id))
                .slice(0, 3);
              if (alternatives.length === 0) {
                return null;
              }
              return (
                <div
                  role="region"
                  aria-label={`Suggested alternatives for ${order.number}`}
                  style={{ marginTop: '8px', display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}
                >
                  <span style={{ fontSize: '0.82rem', fontWeight: 600 }}>Suggested alternatives:</span>
                  {alternatives.map((alt) => (
                    <Button
                      key={alt.id}
                      variant="secondary"
                      onClick={() => {
                        onSelectAlternative?.(alt);
                      }}
                    >
                      Try {alt.name} · {formatMinorCurrency(alt.basePriceMinor, alt.currency)}
                    </Button>
                  ))}
                </div>
              );
            })()}
          </div>
        ) : null}

        <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', fontSize: '0.88rem' }}>
          {order.items.map((it) => (
            <li key={it.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0' }}>
              <span>
                {it.qty}× {it.name}
                {it.variantName !== null ? ` (${it.variantName})` : ''}
              </span>
              <span>{formatMinorCurrency(it.lineTotalMinor, order.currency)}</span>
            </li>
          ))}
        </ul>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: '8px',
            paddingTop: '8px',
            borderTop: '1px dashed var(--tf-color-border)',
          }}
        >
          <strong>Total {formatMinorCurrency(order.totalMinor, order.currency)}</strong>
          {order.canCancel ? (
            <Button
              variant="secondary"
              onClick={() => void onCancelOrder(order.id)}
            >
              {translate(locale, 'guest.cancelOrder')}
            </Button>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cart-drawer-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 50,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'flex-end',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '520px',
          maxHeight: '92vh',
          overflowY: 'auto',
          backgroundColor: 'var(--tf-color-surface)',
          borderTopLeftRadius: '16px',
          borderTopRightRadius: '16px',
          padding: '20px',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 id="cart-drawer-title" style={{ margin: 0 }}>
            {translate(locale, 'guest.cart')} (v{cart.version})
          </h2>
          <Button variant="secondary" onClick={onClose} aria-label="Close cart and orders">
            ✕
          </Button>
        </div>

        {actionMsg !== null ? (
          <p role="status" style={{ color: '#15803d', fontWeight: 600 }}>
            {actionMsg}
          </p>
        ) : null}

        {submitError !== null ? (
          <div
            role="alert"
            style={{
              padding: '12px',
              marginTop: '10px',
              borderRadius: '10px',
              backgroundColor: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#991b1b',
            }}
          >
            <p style={{ margin: 0, fontWeight: 600 }}>{submitError.message}</p>
            {unavailableIds.length > 0 &&
            (submitError.details?.availableCartItemIds?.length ?? 0) > 0 ? (
              <div style={{ marginTop: '8px' }}>
                <Button variant="secondary" loading={busy} onClick={() => void handlePartialFix()}>
                  Remove sold-out item(s) & submit remaining
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {cart.items.length === 0 ? (
          <p style={{ marginTop: '14px', color: 'var(--tf-color-text-muted)' }}>
            {translate(locale, 'guest.emptyCart')}
          </p>
        ) : (
          <div style={{ marginTop: '12px' }}>
            {cart.items.map((line) => (
              <div
                key={line.id}
                style={{
                  padding: '10px 0',
                  borderBottom: '1px solid var(--tf-color-border)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                  <div>
                    <strong>{line.name}</strong>
                    {line.variantName !== null ? ` · ${line.variantName}` : ''}
                    <div style={{ fontSize: '0.8rem', color: 'var(--tf-color-text-muted)' }}>
                      Added by {line.addedByName}
                      {line.modifiers.length > 0
                        ? ` · ${line.modifiers.map((m) => m.name).join(', ')}`
                        : ''}
                    </div>
                  </div>
                  <strong>{formatMinorCurrency(line.lineTotalMinor, cart.currency)}</strong>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '8px' }}>
                  <Button
                    variant="secondary"
                    aria-label={`Decrease ${line.name} quantity`}
                    onClick={() => {
                      if (line.qty <= 1) {
                        void onRemoveItem(line.id);
                      } else {
                        void onUpdateQty(
                          line.id,
                          line.itemId,
                          line.variantId,
                          line.modifiers.map((m) => m.id),
                          line.qty - 1,
                          line.notes,
                        );
                      }
                    }}
                  >
                    −
                  </Button>
                  <span>{line.qty}</span>
                  <Button
                    variant="secondary"
                    aria-label={`Increase ${line.name} quantity`}
                    onClick={() =>
                      void onUpdateQty(
                        line.id,
                        line.itemId,
                        line.variantId,
                        line.modifiers.map((m) => m.id),
                        line.qty + 1,
                        line.notes,
                      )
                    }
                  >
                    +
                  </Button>
                  <Button
                    variant="secondary"
                    aria-label={`Remove ${line.name}`}
                    onClick={() => void onRemoveItem(line.id)}
                  >
                    Remove
                  </Button>
                </div>
              </div>
            ))}

            <div style={{ marginTop: '14px', fontSize: '0.95rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Subtotal</span>
                <span>{formatMinorCurrency(cart.pricing.subtotalMinor, cart.currency)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '4px' }}>
                <span>Tax ({cart.taxMode})</span>
                <span>{formatMinorCurrency(cart.pricing.taxMinor, cart.currency)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '6px', fontWeight: 700, fontSize: '1.05rem' }}>
                <span>Total</span>
                <span>{formatMinorCurrency(cart.pricing.totalMinor, cart.currency)}</span>
              </div>
            </div>

            {cart.pricing.requiresAgeCheck ? (
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  marginTop: '12px',
                  minHeight: '44px',
                  fontSize: '0.9rem',
                  fontWeight: 600,
                }}
              >
                <input
                  type="checkbox"
                  checked={ageConfirmed}
                  onChange={(e) => { setAgeConfirmed(e.target.checked); }}
                />
                <span>{translate(locale, 'guest.ageCheckNotice')}</span>
              </label>
            ) : null}

            <div style={{ marginTop: '14px' }}>
              <Button
                variant="primary"
                loading={busy}
                onClick={() => void handlePlaceOrder()}
                style={{ width: '100%' }}
              >
                {translate(locale, 'guest.placeOrder')} ·{' '}
                {formatMinorCurrency(cart.pricing.totalMinor, cart.currency)}
              </Button>
            </div>
          </div>
        )}

        {cart.orders.length > 0 ? (
          <section aria-label="Placed orders" style={{ marginTop: '24px' }}>
            <h3 style={{ marginBottom: '10px' }}>Placed Table Orders</h3>
            {cart.orders.map(renderOrderStepper)}
          </section>
        ) : null}
      </div>
    </div>
  );
}
