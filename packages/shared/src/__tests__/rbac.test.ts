import { describe, expect, it } from 'vitest';
import {
  assertPermission,
  canManageRole,
  getPermissionsForRole,
  hasPermission,
  Permission,
} from '../rbac.js';

describe('RBAC permissions', () => {
  it('enforces exact role permissions', () => {
    expect(hasPermission('owner', Permission.PAYMENT_REFUND)).toBe(true);
    expect(hasPermission('manager', Permission.AUDIT_VIEW)).toBe(true);
    expect(hasPermission('waiter', Permission.ORDER_CONFIRM)).toBe(true);
    expect(hasPermission('waiter', Permission.PAYMENT_REFUND)).toBe(false);
    expect(hasPermission('kitchen', Permission.ITEM_BUMP)).toBe(true);
    expect(hasPermission('kitchen', Permission.ITEM_86)).toBe(true);
    expect(hasPermission('kitchen', Permission.BILL_VIEW)).toBe(false);
    expect(hasPermission('cashier', Permission.PAYMENT_TAKE_CASH)).toBe(true);
    expect(hasPermission('cashier', Permission.MENU_EDIT)).toBe(false);
  });

  it('throws 403 AppError when permission is missing', () => {
    expect(() => {
      assertPermission('waiter', Permission.ORDER_CONFIRM);
    }).not.toThrow();
    expect(() => {
      assertPermission('kitchen', Permission.ORDER_CONFIRM);
    }).toThrowError(/lacks required permission/);
  });

  it('checks staff management hierarchy', () => {
    expect(canManageRole('owner', 'owner')).toBe(true);
    expect(canManageRole('owner', 'manager')).toBe(true);
    expect(canManageRole('manager', 'waiter')).toBe(true);
    expect(canManageRole('manager', 'cashier')).toBe(true);
    expect(canManageRole('manager', 'manager')).toBe(false);
    expect(canManageRole('manager', 'owner')).toBe(false);
    expect(canManageRole('waiter', 'kitchen')).toBe(false);
    expect(getPermissionsForRole('kitchen')).toEqual([
      Permission.ORDER_VIEW,
      Permission.ITEM_BUMP,
      Permission.ITEM_86,
    ]);
  });
});
