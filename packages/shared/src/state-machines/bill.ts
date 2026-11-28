import { z } from 'zod';
import { fail, ok, type TransitionResult } from './types.js';

export const BillStatusSchema = z.enum(['open', 'partially_paid', 'paid', 'void']);
export type BillStatus = z.infer<typeof BillStatusSchema>;

export type BillEvent =
  | { type: 'RECORD_PAYMENT'; balanceMinor: number }
  | { type: 'REOPEN_ON_NEW_ORDER' }
  | { type: 'VOID_BILL'; reason: string; canVoid: boolean };

export function transitionBill(
  state: BillStatus,
  event: BillEvent,
): TransitionResult<BillStatus> {
  switch (event.type) {
    case 'RECORD_PAYMENT':
      if (state === 'void') {
        return fail('bill', state, event.type, 'Cannot record payment on a voided bill');
      }
      if (event.balanceMinor < 0) {
        return fail('bill', state, event.type, 'Bill balance cannot be negative');
      }
      return ok(event.balanceMinor === 0 ? 'paid' : 'partially_paid');

    case 'REOPEN_ON_NEW_ORDER':
      if (state === 'open' || state === 'partially_paid' || state === 'paid') {
        return ok(state === 'open' ? 'open' : 'partially_paid');
      }
      return fail('bill', state, event.type, 'Cannot reopen a voided bill');

    case 'VOID_BILL':
      if (state === 'void') {
        return fail('bill', state, event.type, 'Bill is already void');
      }
      if (!event.canVoid) {
        return fail('bill', state, event.type, 'Permission denied to void bill');
      }
      if (event.reason.trim().length === 0) {
        return fail('bill', state, event.type, 'Void reason is required');
      }
      return ok('void');
  }
}
