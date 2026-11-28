import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  deriveOrderStatusFromItems,
  transitionBill,
  transitionOrder,
  transitionOrderItem,
  transitionPayment,
  transitionServiceRequest,
  transitionTableSession,
  type OrderItemEvent,
  type OrderItemStatus,
  type TableSessionEvent,
  type TableSessionStatus,
} from '../state-machines/index.js';

describe('state machines', () => {
  it('handles TableSession lifecycle and guards', () => {
    expect(transitionTableSession('open', { type: 'ADD_FIRST_ITEM' })).toEqual({
      ok: true,
      state: 'ordering',
    });
    expect(transitionTableSession('ordering', { type: 'ADD_FIRST_ITEM' }).ok).toBe(false);

    expect(transitionTableSession('ordering', { type: 'REQUEST_BILL' })).toEqual({
      ok: true,
      state: 'paying',
    });
    expect(transitionTableSession('open', { type: 'REQUEST_BILL' }).ok).toBe(false);

    expect(transitionTableSession('paying', { type: 'REOPEN_ORDERING' })).toEqual({
      ok: true,
      state: 'ordering',
    });
    expect(transitionTableSession('closed', { type: 'REOPEN_ORDERING' }).ok).toBe(false);

    expect(transitionTableSession('paying', { type: 'SETTLE_BALANCE', balanceMinor: 0 })).toEqual({
      ok: true,
      state: 'closed',
    });
    expect(transitionTableSession('paying', { type: 'SETTLE_BALANCE', balanceMinor: 100 }).ok).toBe(
      false,
    );
    expect(transitionTableSession('ordering', { type: 'SETTLE_BALANCE', balanceMinor: 0 }).ok).toBe(
      false,
    );

    expect(transitionTableSession('open', { type: 'IDLE_TIMEOUT', unpaidBalanceMinor: 0 })).toEqual({
      ok: true,
      state: 'expired',
    });
    expect(
      transitionTableSession('ordering', { type: 'IDLE_TIMEOUT', unpaidBalanceMinor: 500 }).ok,
    ).toBe(false);
    expect(
      transitionTableSession('closed', { type: 'IDLE_TIMEOUT', unpaidBalanceMinor: 0 }).ok,
    ).toBe(false);

    expect(transitionTableSession('paying', { type: 'MARK_WALKOUT' })).toEqual({
      ok: true,
      state: 'abandoned',
    });
    expect(transitionTableSession('open', { type: 'MARK_WALKOUT' }).ok).toBe(false);
  });

  it('handles Order lifecycle and item status derivation', () => {
    expect(transitionOrder('submitted', { type: 'CONFIRM' })).toEqual({
      ok: true,
      state: 'confirmed',
    });
    expect(transitionOrder('confirmed', { type: 'CONFIRM' }).ok).toBe(false);
    expect(transitionOrder('submitted', { type: 'REJECT', reason: 'Out of stock' })).toEqual({
      ok: true,
      state: 'rejected',
    });
    expect(transitionOrder('submitted', { type: 'REJECT', reason: '   ' }).ok).toBe(false);
    expect(transitionOrder('confirmed', { type: 'REJECT', reason: 'Late' }).ok).toBe(false);
    expect(transitionOrder('submitted', { type: 'CANCEL_BY_GUEST' })).toEqual({
      ok: true,
      state: 'cancelled',
    });
    expect(transitionOrder('confirmed', { type: 'CANCEL_BY_GUEST' }).ok).toBe(false);
    expect(transitionOrder('confirmed', { type: 'ITEMS_FIRED' })).toEqual({
      ok: true,
      state: 'in_progress',
    });
    expect(transitionOrder('submitted', { type: 'ITEMS_FIRED' }).ok).toBe(false);
    expect(transitionOrder('in_progress', { type: 'ITEMS_READY' })).toEqual({
      ok: true,
      state: 'ready',
    });
    expect(transitionOrder('confirmed', { type: 'ITEMS_READY' }).ok).toBe(false);
    expect(transitionOrder('ready', { type: 'ITEMS_SERVED' })).toEqual({
      ok: true,
      state: 'completed',
    });
    expect(transitionOrder('in_progress', { type: 'ITEMS_SERVED' }).ok).toBe(false);

    expect(deriveOrderStatusFromItems('submitted', ['pending'])).toBe('submitted');
    expect(deriveOrderStatusFromItems('confirmed', ['voided'])).toBe('completed');
    expect(deriveOrderStatusFromItems('confirmed', ['pending'])).toBe('confirmed');
    expect(deriveOrderStatusFromItems('confirmed', ['fired', 'pending'])).toBe('in_progress');
    expect(deriveOrderStatusFromItems('in_progress', ['ready', 'served'])).toBe('ready');
    expect(deriveOrderStatusFromItems('ready', ['served', 'voided'])).toBe('completed');
  });

  it('handles OrderItem lifecycle including recall and void permissions', () => {
    expect(transitionOrderItem('pending', { type: 'FIRE' })).toEqual({ ok: true, state: 'fired' });
    expect(transitionOrderItem('fired', { type: 'FIRE' }).ok).toBe(false);
    expect(transitionOrderItem('fired', { type: 'START_PREPARING' })).toEqual({
      ok: true,
      state: 'preparing',
    });
    expect(transitionOrderItem('pending', { type: 'START_PREPARING' }).ok).toBe(false);
    expect(transitionOrderItem('preparing', { type: 'BUMP_READY' })).toEqual({
      ok: true,
      state: 'ready',
    });
    expect(transitionOrderItem('pending', { type: 'BUMP_READY' }).ok).toBe(false);
    expect(transitionOrderItem('ready', { type: 'RECALL' })).toEqual({
      ok: true,
      state: 'preparing',
    });
    expect(transitionOrderItem('fired', { type: 'RECALL' }).ok).toBe(false);
    expect(transitionOrderItem('ready', { type: 'MARK_SERVED' })).toEqual({
      ok: true,
      state: 'served',
    });
    expect(transitionOrderItem('preparing', { type: 'MARK_SERVED' }).ok).toBe(false);
    expect(
      transitionOrderItem('fired', { type: 'VOID', reason: 'Mistake', canVoidServed: false }),
    ).toEqual({ ok: true, state: 'voided' });
    expect(
      transitionOrderItem('voided', { type: 'VOID', reason: 'Dup', canVoidServed: true }).ok,
    ).toBe(false);
    expect(
      transitionOrderItem('fired', { type: 'VOID', reason: ' ', canVoidServed: true }).ok,
    ).toBe(false);
    expect(
      transitionOrderItem('served', { type: 'VOID', reason: 'Wrong dish', canVoidServed: false })
        .ok,
    ).toBe(false);
    expect(
      transitionOrderItem('served', { type: 'VOID', reason: 'Wrong dish', canVoidServed: true }),
    ).toEqual({ ok: true, state: 'voided' });
  });

  it('handles Payment lifecycle across provider, cash, and bank transfer', () => {
    expect(transitionPayment('initiated', { type: 'SUBMIT_PROVIDER' })).toEqual({
      ok: true,
      state: 'pending',
    });
    expect(transitionPayment('pending', { type: 'SUBMIT_PROVIDER' }).ok).toBe(false);
    expect(transitionPayment('initiated', { type: 'START_CASH' })).toEqual({
      ok: true,
      state: 'awaiting_cash',
    });
    expect(transitionPayment('pending', { type: 'START_CASH' }).ok).toBe(false);
    expect(transitionPayment('initiated', { type: 'START_TRANSFER' })).toEqual({
      ok: true,
      state: 'awaiting_transfer',
    });
    expect(transitionPayment('pending', { type: 'START_TRANSFER' }).ok).toBe(false);
    expect(transitionPayment('pending', { type: 'AUTHORIZE' })).toEqual({
      ok: true,
      state: 'authorized',
    });
    expect(transitionPayment('initiated', { type: 'AUTHORIZE' }).ok).toBe(false);
    expect(transitionPayment('authorized', { type: 'CAPTURE' })).toEqual({
      ok: true,
      state: 'captured',
    });
    expect(transitionPayment('awaiting_cash', { type: 'CAPTURE' })).toEqual({
      ok: true,
      state: 'captured',
    });
    expect(transitionPayment('failed', { type: 'CAPTURE' }).ok).toBe(false);
    expect(transitionPayment('pending', { type: 'FAIL' })).toEqual({ ok: true, state: 'failed' });
    expect(transitionPayment('captured', { type: 'FAIL' }).ok).toBe(false);
    expect(transitionPayment('pending', { type: 'CANCEL' })).toEqual({
      ok: true,
      state: 'cancelled',
    });
    expect(transitionPayment('captured', { type: 'CANCEL' }).ok).toBe(false);
    expect(transitionPayment('awaiting_transfer', { type: 'EXPIRE' })).toEqual({
      ok: true,
      state: 'expired',
    });
    expect(transitionPayment('captured', { type: 'EXPIRE' }).ok).toBe(false);
    expect(transitionPayment('captured', { type: 'REFUND_PARTIAL' })).toEqual({
      ok: true,
      state: 'partially_refunded',
    });
    expect(transitionPayment('pending', { type: 'REFUND_PARTIAL' }).ok).toBe(false);
    expect(transitionPayment('partially_refunded', { type: 'REFUND_FULL' })).toEqual({
      ok: true,
      state: 'refunded',
    });
    expect(transitionPayment('failed', { type: 'REFUND_FULL' }).ok).toBe(false);
  });

  it('handles ServiceRequest and Bill lifecycles', () => {
    expect(transitionServiceRequest('open', { type: 'ESCALATE_SLA' })).toEqual({
      ok: true,
      state: 'escalated',
    });
    expect(transitionServiceRequest('resolved', { type: 'ESCALATE_SLA' }).ok).toBe(false);
    expect(transitionServiceRequest('escalated', { type: 'ACKNOWLEDGE' })).toEqual({
      ok: true,
      state: 'acknowledged',
    });
    expect(transitionServiceRequest('resolved', { type: 'ACKNOWLEDGE' }).ok).toBe(false);
    expect(transitionServiceRequest('acknowledged', { type: 'RESOLVE' })).toEqual({
      ok: true,
      state: 'resolved',
    });
    expect(transitionServiceRequest('cancelled', { type: 'RESOLVE' }).ok).toBe(false);
    expect(transitionServiceRequest('open', { type: 'CANCEL_BY_GUEST' })).toEqual({
      ok: true,
      state: 'cancelled',
    });
    expect(transitionServiceRequest('resolved', { type: 'CANCEL_BY_GUEST' }).ok).toBe(false);

    expect(transitionBill('open', { type: 'RECORD_PAYMENT', balanceMinor: 500 })).toEqual({
      ok: true,
      state: 'partially_paid',
    });
    expect(transitionBill('partially_paid', { type: 'RECORD_PAYMENT', balanceMinor: 0 })).toEqual({
      ok: true,
      state: 'paid',
    });
    expect(transitionBill('open', { type: 'RECORD_PAYMENT', balanceMinor: -1 }).ok).toBe(false);
    expect(transitionBill('void', { type: 'RECORD_PAYMENT', balanceMinor: 0 }).ok).toBe(false);
    expect(transitionBill('paid', { type: 'REOPEN_ON_NEW_ORDER' })).toEqual({
      ok: true,
      state: 'partially_paid',
    });
    expect(transitionBill('open', { type: 'REOPEN_ON_NEW_ORDER' })).toEqual({
      ok: true,
      state: 'open',
    });
    expect(transitionBill('void', { type: 'REOPEN_ON_NEW_ORDER' }).ok).toBe(false);
    expect(transitionBill('open', { type: 'VOID_BILL', reason: 'Test', canVoid: true })).toEqual({
      ok: true,
      state: 'void',
    });
    expect(transitionBill('void', { type: 'VOID_BILL', reason: 'Test', canVoid: true }).ok).toBe(
      false,
    );
    expect(transitionBill('open', { type: 'VOID_BILL', reason: 'Test', canVoid: false }).ok).toBe(
      false,
    );
    expect(transitionBill('open', { type: 'VOID_BILL', reason: ' ', canVoid: true }).ok).toBe(false);
  });

  it('maintains terminal state invariants under random event sequences', () => {
    const sessionEvents: TableSessionEvent[] = [
      { type: 'ADD_FIRST_ITEM' },
      { type: 'REQUEST_BILL' },
      { type: 'REOPEN_ORDERING' },
      { type: 'SETTLE_BALANCE', balanceMinor: 0 },
      { type: 'IDLE_TIMEOUT', unpaidBalanceMinor: 0 },
      { type: 'MARK_WALKOUT' },
    ];
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...sessionEvents), { maxLength: 30 }), (events) => {
        let state: TableSessionStatus = 'open';
        for (const ev of events) {
          const res = transitionTableSession(state, ev);
          if (state === 'closed' || state === 'expired' || state === 'abandoned') {
            expect(res.ok).toBe(false);
          }
          if (res.ok) {
            state = res.state;
          }
        }
      }),
    );

    const itemEvents: OrderItemEvent[] = [
      { type: 'FIRE' },
      { type: 'START_PREPARING' },
      { type: 'BUMP_READY' },
      { type: 'RECALL' },
      { type: 'MARK_SERVED' },
      { type: 'VOID', reason: 'Cancelled', canVoidServed: false },
    ];
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...itemEvents), { maxLength: 25 }), (events) => {
        let state: OrderItemStatus = 'pending';
        for (const ev of events) {
          const res = transitionOrderItem(state, ev);
          if (state === 'voided') {
            expect(res.ok).toBe(false);
          }
          if (res.ok) {
            state = res.state;
          }
        }
      }),
    );
  });
});
