import { useState } from 'react';
import {
  formatMinorCurrency,
  hasPermission,
  Permission,
  type Role,
  type StaffOrderView,
} from '@tableflow/shared';
import { Button } from '@tableflow/ui';

export interface StaffOrdersInboxProps {
  readonly role: Role;
  readonly orders: readonly StaffOrderView[];
  readonly onConfirmOrder: (orderId: string) => void;
  readonly onRejectOrder: (orderId: string, reason: string) => void;
  readonly onVoidItem: (orderItemId: string, reason: string) => void;
}

export function StaffOrdersInbox({
  role,
  orders,
  onConfirmOrder,
  onRejectOrder,
  onVoidItem,
}: StaffOrdersInboxProps) {
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const canConfirm = hasPermission(role, Permission.ORDER_CONFIRM);
  const canReject = hasPermission(role, Permission.ORDER_REJECT);
  const canVoid = hasPermission(role, Permission.ITEM_VOID);
  const canVoidServed = hasPermission(role, Permission.ITEM_VOID_SERVED);

  const submittedCount = orders.filter((o) => o.status === 'submitted').length;

  return (
    <section aria-label="Staff Orders Inbox">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '16px',
        }}
      >
        <div>
          <h2 style={{ margin: 0 }}>Live Orders Queue</h2>
          <p style={{ margin: '4px 0 0', color: 'var(--tf-color-text-muted)' }}>
            {submittedCount} awaiting confirmation · {orders.length} total
          </p>
        </div>
      </div>

      {orders.length === 0 ? (
        <p>No active orders in queue.</p>
      ) : (
        <div style={{ display: 'grid', gap: '12px' }}>
          {orders.map((order) => (
            <article
              key={order.id}
              style={{
                border:
                  order.status === 'submitted'
                    ? '2px solid #d97706'
                    : '1px solid var(--tf-color-border)',
                borderRadius: '12px',
                padding: '16px',
                backgroundColor: order.status === 'submitted' ? '#fffbeb' : '#ffffff',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '12px',
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <strong style={{ fontSize: '1.1rem' }}>
                    {order.number} · {order.tableLabel} ({order.tableCode})
                  </strong>
                  <div style={{ fontSize: '0.85rem', color: 'var(--tf-color-text-muted)' }}>
                    Round {order.roundNo} · Status: <strong>{order.status.toUpperCase()}</strong>
                  </div>
                </div>
                <strong>{formatMinorCurrency(order.totalMinor, order.currency)}</strong>
              </div>

              <ul style={{ listStyle: 'none', padding: 0, margin: '12px 0', display: 'grid', gap: '8px' }}>
                {order.items.map((item) => {
                  const voidBlockedForRole = item.status === 'served' && !canVoidServed;
                  const showVoidBtn =
                    canVoid && item.status !== 'voided' && !voidBlockedForRole;
                  return (
                    <li
                      key={item.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '8px',
                        borderRadius: '8px',
                        backgroundColor: '#f8fafc',
                      }}
                    >
                      <div>
                        <span>
                          {item.qty}× <strong>{item.name}</strong>
                          {item.variantName !== null ? ` (${item.variantName})` : ''}
                        </span>
                        <div style={{ fontSize: '0.8rem', color: 'var(--tf-color-text-muted)' }}>
                          {item.stationName ?? 'Unrouted'} · {item.status}
                          {item.notes !== null ? ` · Note: ${item.notes}` : ''}
                        </div>
                      </div>
                      {showVoidBtn ? (
                        <Button
                          variant="danger"
                          aria-label={`Void ${item.name}`}
                          onClick={() => {
                            onVoidItem(item.id, 'Staff void from inbox');
                          }}
                        >
                          Void
                        </Button>
                      ) : voidBlockedForRole ? (
                        <span style={{ fontSize: '0.78rem', color: '#64748b' }}>
                          Manager needed to void served
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>

              {order.status === 'submitted' ? (
                <div
                  style={{
                    display: 'flex',
                    gap: '8px',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    marginTop: '10px',
                  }}
                >
                  {canConfirm ? (
                    <Button
                      variant="primary"
                      onClick={() => {
                        onConfirmOrder(order.id);
                      }}
                    >
                      Confirm &amp; Fire
                    </Button>
                  ) : null}

                  {canReject ? (
                    <>
                      <label htmlFor={`reject-reason-${order.id}`} style={{ position: 'absolute', left: '-9999px' }}>
                        Rejection reason for {order.number}
                      </label>
                      <input
                        id={`reject-reason-${order.id}`}
                        type="text"
                        placeholder="Rejection reason…"
                        value={rejectReasons[order.id] ?? ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          setRejectReasons((prev) => ({ ...prev, [order.id]: val }));
                        }}
                        style={{
                          minHeight: '44px',
                          padding: '0 10px',
                          borderRadius: '8px',
                          border: '1px solid var(--tf-color-border)',
                        }}
                      />
                      <Button
                        variant="danger"
                        onClick={() => {
                          const reason = (rejectReasons[order.id] ?? '').trim() || 'Item unavailable';
                          onRejectOrder(order.id, reason);
                        }}
                      >
                        Reject Order
                      </Button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
