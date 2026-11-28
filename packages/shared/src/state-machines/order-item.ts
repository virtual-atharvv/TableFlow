import { z } from 'zod';
import { fail, ok, type TransitionResult } from './types.js';

export const OrderItemStatusSchema = z.enum([
  'pending',
  'fired',
  'preparing',
  'ready',
  'served',
  'voided',
]);
export type OrderItemStatus = z.infer<typeof OrderItemStatusSchema>;

export type OrderItemEvent =
  | { type: 'FIRE' }
  | { type: 'START_PREPARING' }
  | { type: 'BUMP_READY' }
  | { type: 'RECALL' }
  | { type: 'MARK_SERVED' }
  | { type: 'VOID'; reason: string; canVoidServed: boolean };

export function transitionOrderItem(
  state: OrderItemStatus,
  event: OrderItemEvent,
): TransitionResult<OrderItemStatus> {
  switch (event.type) {
    case 'FIRE':
      if (state === 'pending') {
        return ok('fired');
      }
      return fail('order_item', state, event.type, 'Can only fire a pending item');

    case 'START_PREPARING':
      if (state === 'fired') {
        return ok('preparing');
      }
      return fail('order_item', state, event.type, 'Can only start preparing a fired item');

    case 'BUMP_READY':
      if (state === 'fired' || state === 'preparing') {
        return ok('ready');
      }
      return fail('order_item', state, event.type, 'Can only bump fired or preparing item to ready');

    case 'RECALL':
      if (state === 'ready') {
        return ok('preparing');
      }
      return fail('order_item', state, event.type, 'Can only recall a ready item back to preparing');

    case 'MARK_SERVED':
      if (state === 'ready') {
        return ok('served');
      }
      return fail('order_item', state, event.type, 'Can only serve a ready item');

    case 'VOID':
      if (state === 'voided') {
        return fail('order_item', state, event.type, 'Item is already voided');
      }
      if (event.reason.trim().length === 0) {
        return fail('order_item', state, event.type, 'Void reason is required');
      }
      if (state === 'served' && !event.canVoidServed) {
        return fail(
          'order_item',
          state,
          event.type,
          'Manager permission required to void an already served item',
        );
      }
      return ok('voided');
  }
}
