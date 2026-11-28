import { z } from 'zod';
import { fail, ok, type TransitionResult } from './types.js';

export const PaymentStatusSchema = z.enum([
  'initiated',
  'pending',
  'authorized',
  'awaiting_cash',
  'awaiting_transfer',
  'captured',
  'partially_refunded',
  'refunded',
  'failed',
  'cancelled',
  'expired',
]);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

export type PaymentEvent =
  | { type: 'SUBMIT_PROVIDER' }
  | { type: 'START_CASH' }
  | { type: 'START_TRANSFER' }
  | { type: 'AUTHORIZE' }
  | { type: 'CAPTURE' }
  | { type: 'FAIL' }
  | { type: 'CANCEL' }
  | { type: 'EXPIRE' }
  | { type: 'REFUND_PARTIAL' }
  | { type: 'REFUND_FULL' };

export function transitionPayment(
  state: PaymentStatus,
  event: PaymentEvent,
): TransitionResult<PaymentStatus> {
  switch (event.type) {
    case 'SUBMIT_PROVIDER':
      if (state === 'initiated') {
        return ok('pending');
      }
      return fail('payment', state, event.type, 'Can only submit provider payment from initiated');

    case 'START_CASH':
      if (state === 'initiated') {
        return ok('awaiting_cash');
      }
      return fail('payment', state, event.type, 'Can only enter awaiting_cash from initiated');

    case 'START_TRANSFER':
      if (state === 'initiated') {
        return ok('awaiting_transfer');
      }
      return fail('payment', state, event.type, 'Can only enter awaiting_transfer from initiated');

    case 'AUTHORIZE':
      if (state === 'pending') {
        return ok('authorized');
      }
      return fail('payment', state, event.type, 'Can only authorize from pending');

    case 'CAPTURE':
      if (
        state === 'pending' ||
        state === 'authorized' ||
        state === 'awaiting_cash' ||
        state === 'awaiting_transfer'
      ) {
        return ok('captured');
      }
      return fail('payment', state, event.type, 'Cannot capture payment in current state');

    case 'FAIL':
      if (state === 'pending' || state === 'authorized') {
        return ok('failed');
      }
      return fail('payment', state, event.type, 'Can only fail pending or authorized payment');

    case 'CANCEL':
      if (
        state === 'initiated' ||
        state === 'pending' ||
        state === 'authorized' ||
        state === 'awaiting_cash' ||
        state === 'awaiting_transfer'
      ) {
        return ok('cancelled');
      }
      return fail('payment', state, event.type, 'Cannot cancel payment after capture');

    case 'EXPIRE':
      if (state === 'pending' || state === 'awaiting_transfer') {
        return ok('expired');
      }
      return fail('payment', state, event.type, 'Can only expire pending or awaiting_transfer payment');

    case 'REFUND_PARTIAL':
      if (state === 'captured' || state === 'partially_refunded') {
        return ok('partially_refunded');
      }
      return fail('payment', state, event.type, 'Can only refund captured payments');

    case 'REFUND_FULL':
      if (state === 'captured' || state === 'partially_refunded') {
        return ok('refunded');
      }
      return fail('payment', state, event.type, 'Can only refund captured payments');
  }
}
