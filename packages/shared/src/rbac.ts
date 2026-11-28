import { z } from 'zod';
import { AppError, ErrorCode } from './errors.js';

export const RoleSchema = z.enum(['owner', 'manager', 'waiter', 'kitchen', 'cashier']);
export type Role = z.infer<typeof RoleSchema>;

export const Permission = {
  ORDER_VIEW: 'order:view',
  ORDER_CONFIRM: 'order:confirm',
  ORDER_REJECT: 'order:reject',
  ORDER_CREATE_ON_BEHALF: 'order:create_on_behalf',
  ITEM_BUMP: 'item:bump',
  ITEM_SERVE: 'item:serve',
  ITEM_VOID: 'item:void',
  ITEM_VOID_SERVED: 'item:void_served',
  ITEM_86: 'item:86',
  TABLE_MANAGE: 'table:manage',
  REQUEST_ACK: 'request:ack',
  REQUEST_RESOLVE: 'request:resolve',
  BILL_VIEW: 'bill:view',
  BILL_ADJUST: 'bill:adjust',
  BILL_COMP: 'bill:comp',
  BILL_DISCOUNT: 'bill:discount',
  PAYMENT_TAKE_CASH: 'payment:take_cash',
  PAYMENT_REFUND: 'payment:refund',
  BILL_VOID: 'bill:void',
  MENU_EDIT: 'menu:edit',
  STAFF_MANAGE: 'staff:manage',
  SETTINGS_EDIT: 'settings:edit',
  PAYMENTS_CONFIG: 'payments:config',
  REPORTS_VIEW: 'reports:view',
  AUDIT_VIEW: 'audit:view',
  DEVICE_MANAGE: 'device:manage',
} as const;

export type Permission = (typeof Permission)[keyof typeof Permission];

const ALL_PERMISSIONS: readonly Permission[] = Object.values(Permission);

export const ROLE_PERMISSIONS: Readonly<Record<Role, ReadonlySet<Permission>>> = {
  owner: new Set(ALL_PERMISSIONS),
  manager: new Set(ALL_PERMISSIONS),
  waiter: new Set<Permission>([
    Permission.ORDER_VIEW,
    Permission.ORDER_CONFIRM,
    Permission.ORDER_REJECT,
    Permission.ORDER_CREATE_ON_BEHALF,
    Permission.ITEM_SERVE,
    Permission.ITEM_VOID,
    Permission.ITEM_86,
    Permission.TABLE_MANAGE,
    Permission.REQUEST_ACK,
    Permission.REQUEST_RESOLVE,
    Permission.BILL_VIEW,
    Permission.PAYMENT_TAKE_CASH,
  ]),
  kitchen: new Set<Permission>([
    Permission.ORDER_VIEW,
    Permission.ITEM_BUMP,
    Permission.ITEM_86,
  ]),
  cashier: new Set<Permission>([
    Permission.ORDER_VIEW,
    Permission.ORDER_CREATE_ON_BEHALF,
    Permission.TABLE_MANAGE,
    Permission.REQUEST_ACK,
    Permission.REQUEST_RESOLVE,
    Permission.BILL_VIEW,
    Permission.BILL_ADJUST,
    Permission.BILL_DISCOUNT,
    Permission.PAYMENT_TAKE_CASH,
    Permission.REPORTS_VIEW,
  ]),
};

const ROLE_RANK: Readonly<Record<Role, number>> = {
  owner: 5,
  manager: 4,
  cashier: 3,
  waiter: 2,
  kitchen: 1,
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export function assertPermission(role: Role, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    throw new AppError({
      code: ErrorCode.AUTH_FORBIDDEN,
      httpStatus: 403,
      message: `Role "${role}" lacks required permission "${permission}"`,
      details: { role, permission },
    });
  }
}

export function canManageRole(actorRole: Role, targetRole: Role): boolean {
  if (actorRole === 'owner') {
    return true;
  }
  if (actorRole === 'manager') {
    return ROLE_RANK[targetRole] < ROLE_RANK.manager;
  }
  return false;
}

export function getPermissionsForRole(role: Role): readonly Permission[] {
  return Array.from(ROLE_PERMISSIONS[role]);
}
