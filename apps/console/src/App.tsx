import { hasPermission, Permission, type Role } from '@tableflow/shared';
import { Button } from '@tableflow/ui';
import '@tableflow/ui/tokens.css';

export interface ConsoleNavItem {
  readonly path: '/floor' | '/orders' | '/cashier' | '/kds' | '/admin';
  readonly label: string;
  readonly requiredPermission: Permission;
}

export const CONSOLE_NAV_ITEMS: readonly ConsoleNavItem[] = [
  { path: '/floor', label: 'Floor', requiredPermission: Permission.TABLE_MANAGE },
  { path: '/orders', label: 'Orders', requiredPermission: Permission.ORDER_VIEW },
  { path: '/cashier', label: 'Cashier', requiredPermission: Permission.BILL_VIEW },
  { path: '/kds', label: 'KDS', requiredPermission: Permission.ITEM_BUMP },
  { path: '/admin', label: 'Admin', requiredPermission: Permission.MENU_EDIT },
];

export function getVisibleNavItems(role: Role): readonly ConsoleNavItem[] {
  return CONSOLE_NAV_ITEMS.filter((item) => hasPermission(role, item.requiredPermission));
}

export function ConsoleShell({
  role = 'owner',
  activePath = '/orders',
  onNavigate,
}: {
  readonly role?: Role;
  readonly activePath?: ConsoleNavItem['path'];
  readonly onNavigate?: (path: ConsoleNavItem['path']) => void;
}) {
  const navItems = getVisibleNavItems(role);

  return (
    <div
      style={{
        minHeight: '100vh',
        backgroundColor: 'var(--tf-color-surface)',
        color: 'var(--tf-color-text)',
        fontFamily: 'system-ui, sans-serif',
      }}
    >
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '12px 16px',
          borderBottom: '1px solid var(--tf-color-border)',
        }}
      >
        <strong>TableFlow Console</strong>
        <nav aria-label="Console navigation" style={{ display: 'flex', gap: '8px' }}>
          {navItems.map((item) => (
            <Button
              key={item.path}
              variant={item.path === activePath ? 'primary' : 'secondary'}
              onClick={() => onNavigate?.(item.path)}
            >
              {item.label}
            </Button>
          ))}
        </nav>
      </header>
      <main style={{ padding: '24px' }}>
        <h1>{navItems.find((i) => i.path === activePath)?.label ?? 'Console'}</h1>
        <p>Role-gated console ready ({role}).</p>
      </main>
    </div>
  );
}
