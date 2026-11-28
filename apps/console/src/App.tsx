import { useState } from 'react';
import {
  hasPermission,
  Permission,
  type KdsTicketView,
  type Role,
  type ServiceRequestView,
  type StaffOrderView,
} from '@tableflow/shared';
import { Button } from '@tableflow/ui';
import '@tableflow/ui/tokens.css';
import {
  AdminMenuManager,
  type AdminCatalogCategory,
  type AdminCatalogItem,
} from './components/AdminMenuManager.js';
import { FloorEditor, type FloorTableView } from './components/FloorEditor.js';
import { KdsBoard, type KdsStationView } from './components/KdsBoard.js';
import { StaffOrdersInbox } from './components/StaffOrdersInbox.js';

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
  activePath: initialPath = '/orders',
  initialItems = [],
  initialCategories = [],
  initialTables = [],
  initialOrders = [],
  initialTickets = [],
  initialStations = [],
  initialRequests = [],
  onNavigate,
}: {
  readonly role?: Role;
  readonly activePath?: ConsoleNavItem['path'];
  readonly initialItems?: readonly AdminCatalogItem[];
  readonly initialCategories?: readonly AdminCatalogCategory[];
  readonly initialTables?: readonly FloorTableView[];
  readonly initialOrders?: readonly StaffOrderView[];
  readonly initialTickets?: readonly KdsTicketView[];
  readonly initialStations?: readonly KdsStationView[];
  readonly initialRequests?: readonly ServiceRequestView[];
  readonly onNavigate?: (path: ConsoleNavItem['path']) => void;
}) {
  const navItems = getVisibleNavItems(role);
  const [activePath, setActivePath] = useState<ConsoleNavItem['path']>(initialPath);
  const [items, setItems] = useState<readonly AdminCatalogItem[]>(initialItems);
  const [tables, setTables] = useState<readonly FloorTableView[]>(initialTables);
  const [orders, setOrders] = useState<readonly StaffOrderView[]>(initialOrders);
  const [tickets, setTickets] = useState<readonly KdsTicketView[]>(initialTickets);
  const [requests, setRequests] = useState<readonly ServiceRequestView[]>(initialRequests);

  const selectPath = (path: ConsoleNavItem['path']) => {
    setActivePath(path);
    onNavigate?.(path);
  };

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
              onClick={() => {
                selectPath(item.path);
              }}
            >
              {item.label}
            </Button>
          ))}
        </nav>
      </header>
      <main style={{ padding: '24px' }}>
        <h1>{navItems.find((i) => i.path === activePath)?.label ?? 'Console'}</h1>
        {activePath === '/floor' && hasPermission(role, Permission.TABLE_MANAGE) ? (
          <FloorEditor
            tables={tables}
            requests={requests}
            onMoveTable={(tableId, x, y) => {
              setTables((prev) => prev.map((t) => (t.id === tableId ? { ...t, x, y } : t)));
            }}
            onRotateQr={(tableId) => {
              setTables((prev) =>
                prev.map((t) =>
                  t.id === tableId ? { ...t, qrKeyVersion: (t.qrKeyVersion ?? 1) + 1 } : t,
                ),
              );
            }}
            onAckRequest={(reqId) => {
              setRequests((prev) =>
                prev.map((r) => (r.id === reqId ? { ...r, status: 'acknowledged' } : r)),
              );
            }}
            onResolveRequest={(reqId) => {
              const targetReq = requests.find((r) => r.id === reqId);
              setRequests((prev) => prev.filter((r) => r.id !== reqId));
              if (targetReq !== undefined) {
                setTables((prev) =>
                  prev.map((t) =>
                    t.id === targetReq.tableId
                      ? { ...t, status: 'occupied', openRequestsCount: 0 }
                      : t,
                  ),
                );
              }
            }}
            onUpdateTableStatus={(tableId, status) => {
              setTables((prev) => prev.map((t) => (t.id === tableId ? { ...t, status } : t)));
            }}
          />
        ) : activePath === '/admin' && hasPermission(role, Permission.MENU_EDIT) ? (
          <AdminMenuManager
            items={items}
            categories={initialCategories}
            onToggle86={(itemId, nextAvail) => {
              setItems((prev) =>
                prev.map((it) => (it.id === itemId ? { ...it, is_available: nextAvail } : it)),
              );
            }}
            onCreateItem={(input) => {
              setItems((prev) => [
                ...prev,
                {
                  id: `local-${prev.length + 1}`,
                  category_id: input.categoryId,
                  sku: null,
                  base_price_minor: input.basePriceMinor,
                  currency: 'INR',
                  spice_level: input.spiceLevel,
                  is_vegetarian: input.isVegetarian,
                  is_available: true,
                  translations: [
                    { locale: 'en', name: input.nameEn, description: '' },
                    { locale: 'hi', name: input.nameHi, description: '' },
                  ],
                  allergens: [],
                },
              ]);
            }}
          />
        ) : activePath === '/orders' && hasPermission(role, Permission.ORDER_VIEW) ? (
          <StaffOrdersInbox
            role={role}
            orders={orders}
            onConfirmOrder={(orderId) => {
              setOrders((prev) =>
                prev.map((o) =>
                  o.id === orderId
                    ? {
                        ...o,
                        status: 'in_progress',
                        items: o.items.map((it) =>
                          it.status === 'pending' ? { ...it, status: 'fired' } : it,
                        ),
                      }
                    : o,
                ),
              );
            }}
            onRejectOrder={(orderId, reason) => {
              setOrders((prev) =>
                prev.map((o) =>
                  o.id === orderId ? { ...o, status: 'rejected', rejectedReason: reason } : o,
                ),
              );
            }}
            onVoidItem={(orderItemId, reason) => {
              setOrders((prev) =>
                prev.map((o) => ({
                  ...o,
                  items: o.items.map((it) =>
                    it.id === orderItemId ? { ...it, status: 'voided', voidReason: reason } : it,
                  ),
                })),
              );
            }}
          />
        ) : activePath === '/kds' && hasPermission(role, Permission.ITEM_BUMP) ? (
          <KdsBoard
            role={role}
            tickets={tickets}
            stations={initialStations}
            onStartPreparing={(orderItemId) => {
              setTickets((prev) =>
                prev.map((t) => ({
                  ...t,
                  items: t.items.map((it) =>
                    it.id === orderItemId ? { ...it, status: 'preparing' } : it,
                  ),
                })),
              );
            }}
            onBump={(orderItemId) => {
              setTickets((prev) =>
                prev.map((t) => ({
                  ...t,
                  items: t.items.map((it) =>
                    it.id === orderItemId ? { ...it, status: 'ready' } : it,
                  ),
                })),
              );
            }}
            onRecall={(orderItemId) => {
              setTickets((prev) =>
                prev.map((t) => ({
                  ...t,
                  items: t.items.map((it) =>
                    it.id === orderItemId ? { ...it, status: 'preparing' } : it,
                  ),
                })),
              );
            }}
            onServe={(orderItemId) => {
              setTickets((prev) =>
                prev.map((t) => ({
                  ...t,
                  items: t.items.map((it) =>
                    it.id === orderItemId ? { ...it, status: 'served' } : it,
                  ),
                })),
              );
            }}
          />
        ) : (
          <p>Role-gated console ready ({role}).</p>
        )}
      </main>
    </div>
  );
}
