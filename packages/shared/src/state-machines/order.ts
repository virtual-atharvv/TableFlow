import { z } from 'zod';
import { fail, ok, type TransitionResult } from './types.js';
import type { OrderItemStatus } from './order-item.js';

export const OrderStatusSchema = z.enum([
  'submitted',
  'confirmed',
  'in_progress',
  'ready',
  'completed',
  'rejected',
  'cancelled',
]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

export type OrderEvent =
  | { type: 'CONFIRM' }
  | { type: 'REJECT'; reason: string }
  | { type: 'CANCEL_BY_GUEST' }
  | { type: 'ITEMS_FIRED' }
  | { type: 'ITEMS_READY' }
  | { type: 'ITEMS_SERVED' };

export function transitionOrder(
  state: OrderStatus,
  event: OrderEvent,
): TransitionResult<OrderStatus> {
  switch (event.type) {
    case 'CONFIRM':
      if (state === 'submitted') {
        return ok('confirmed');
      }
      return fail('order', state, event.type, 'Order can only be confirmed from submitted');

    case 'REJECT':
      if (state === 'submitted' && event.reason.trim().length > 0) {
        return ok('rejected');
      }
      return fail(
        'order',
        state,
        event.type,
        event.reason.trim().length === 0
          ? 'Rejection reason is required'
          : 'Can only reject a submitted order',
      );

    case 'CANCEL_BY_GUEST':
      if (state === 'submitted') {
        return ok('cancelled');
      }
      return fail(
        'order',
        state,
        event.type,
        'Guest can only cancel an order before confirmation',
      );

    case 'ITEMS_FIRED':
      if (state === 'confirmed') {
        return ok('in_progress');
      }
      return fail('order', state, event.type, 'Can only move to in_progress from confirmed');

    case 'ITEMS_READY':
      if (state === 'in_progress') {
        return ok('ready');
      }
      return fail('order', state, event.type, 'Can only move to ready from in_progress');

    case 'ITEMS_SERVED':
      if (state === 'ready') {
        return ok('completed');
      }
      return fail('order', state, event.type, 'Can only move to completed from ready');
  }
}

export function deriveOrderStatusFromItems(
  currentOrderStatus: OrderStatus,
  itemStatuses: readonly OrderItemStatus[],
): OrderStatus {
  if (
    currentOrderStatus === 'submitted' ||
    currentOrderStatus === 'rejected' ||
    currentOrderStatus === 'cancelled'
  ) {
    return currentOrderStatus;
  }

  const activeItems = itemStatuses.filter((s) => s !== 'voided');
  if (activeItems.length === 0) {
    return 'completed';
  }

  if (activeItems.every((s) => s === 'served')) {
    return 'completed';
  }
  if (activeItems.every((s) => s === 'ready' || s === 'served')) {
    return 'ready';
  }
  if (activeItems.some((s) => s === 'fired' || s === 'preparing' || s === 'ready' || s === 'served')) {
    return 'in_progress';
  }
  return 'confirmed';
}
