import { z } from 'zod';
import { fail, ok, type TransitionResult } from './types.js';

export const TableSessionStatusSchema = z.enum([
  'open',
  'ordering',
  'paying',
  'closed',
  'expired',
  'abandoned',
]);
export type TableSessionStatus = z.infer<typeof TableSessionStatusSchema>;

export type TableSessionEvent =
  | { type: 'ADD_FIRST_ITEM' }
  | { type: 'REQUEST_BILL' }
  | { type: 'REOPEN_ORDERING' }
  | { type: 'SETTLE_BALANCE'; balanceMinor: number }
  | { type: 'IDLE_TIMEOUT'; unpaidBalanceMinor: number }
  | { type: 'MARK_WALKOUT' };

export function transitionTableSession(
  state: TableSessionStatus,
  event: TableSessionEvent,
): TransitionResult<TableSessionStatus> {
  switch (event.type) {
    case 'ADD_FIRST_ITEM':
      if (state === 'open') {
        return ok('ordering');
      }
      return fail('table_session', state, event.type, 'Can only enter ordering from open');

    case 'REQUEST_BILL':
      if (state === 'ordering') {
        return ok('paying');
      }
      return fail('table_session', state, event.type, 'Can only request bill from ordering');

    case 'REOPEN_ORDERING':
      if (state === 'paying') {
        return ok('ordering');
      }
      return fail('table_session', state, event.type, 'Can only reopen ordering from paying');

    case 'SETTLE_BALANCE':
      if (state === 'paying' && event.balanceMinor === 0) {
        return ok('closed');
      }
      return fail(
        'table_session',
        state,
        event.type,
        event.balanceMinor !== 0
          ? 'Cannot close session with non-zero balance'
          : 'Can only settle balance from paying',
      );

    case 'IDLE_TIMEOUT':
      if (state === 'open' || (state === 'ordering' && event.unpaidBalanceMinor === 0)) {
        return ok('expired');
      }
      return fail(
        'table_session',
        state,
        event.type,
        event.unpaidBalanceMinor > 0
          ? 'Cannot auto-expire session with unpaid balance'
          : 'Cannot expire session in current state',
      );

    case 'MARK_WALKOUT':
      if (state === 'ordering' || state === 'paying') {
        return ok('abandoned');
      }
      return fail('table_session', state, event.type, 'Can only mark walk-out from ordering/paying');
  }
}
