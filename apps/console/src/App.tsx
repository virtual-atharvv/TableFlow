import { useState } from 'react';
import {
  hasPermission,
  Permission,
  type AdminDealView,
  type AdminReportResponse,
  type AdminSettingsView,
  type BillView,
  type KdsTicketView,
  type Role,
  type ServiceRequestView,
  type StaffOrderView,
  type StaffReviewAlertView,
} from '@tableflow/shared';
import { Button } from '@tableflow/ui';
import '@tableflow/ui/tokens.css';
import { AdminDashboard, type AdminAuditEntryView } from './components/AdminDashboard.js';
import type {
  AdminCatalogCategory,
  AdminCatalogItem,
} from './components/AdminMenuManager.js';
import { CashierView, type CashierBillSummary } from './components/CashierView.js';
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
  initialBills = [],
  initialSelectedBill = null,
  initialReviews = [],
  initialDeals = [],
  initialSettings,
  initialReport,
  initialAuditLogs = [],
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
  readonly initialBills?: readonly CashierBillSummary[];
  readonly initialSelectedBill?: BillView | null;
  readonly initialReviews?: readonly StaffReviewAlertView[];
  readonly initialDeals?: readonly AdminDealView[];
  readonly initialSettings?: AdminSettingsView | undefined;
  readonly initialReport?: AdminReportResponse | undefined;
  readonly initialAuditLogs?: readonly AdminAuditEntryView[];
  readonly onNavigate?: (path: ConsoleNavItem['path']) => void;
}) {
  const navItems = getVisibleNavItems(role);
  const [activePath, setActivePath] = useState<ConsoleNavItem['path']>(initialPath);
  const [items, setItems] = useState<readonly AdminCatalogItem[]>(initialItems);
  const [tables, setTables] = useState<readonly FloorTableView[]>(initialTables);
  const [orders, setOrders] = useState<readonly StaffOrderView[]>(initialOrders);
  const [tickets, setTickets] = useState<readonly KdsTicketView[]>(initialTickets);
  const [requests, setRequests] = useState<readonly ServiceRequestView[]>(initialRequests);
  const [bills, setBills] = useState<readonly CashierBillSummary[]>(initialBills);
  const [selectedBill, setSelectedBill] = useState<BillView | null>(initialSelectedBill);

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
          <AdminDashboard
            role={role}
            items={items}
            categories={initialCategories}
            initialDeals={initialDeals}
            initialSettings={initialSettings}
            initialReport={initialReport}
            initialAuditLogs={initialAuditLogs}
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
        ) : activePath === '/cashier' && hasPermission(role, Permission.BILL_VIEW) ? (
          <CashierView
            role={role}
            bills={bills}
            selectedBill={selectedBill}
            reviews={initialReviews}
            onCaptureCash={(paymentId) => {
              setSelectedBill((prev) => {
                if (prev === null) {
                  return null;
                }
                const target = prev.payments.find((p) => p.id === paymentId);
                if (target === undefined) {
                  return prev;
                }
                const nextPaid = prev.paidMinor + target.amountMinor + target.tipMinor;
                const nextBal = Math.max(0, prev.totalMinor - nextPaid);
                const updated: BillView = {
                  ...prev,
                  paidMinor: nextPaid,
                  balanceMinor: nextBal,
                  status: nextBal === 0 ? 'paid' : 'partially_paid',
                  payments: prev.payments.map((p) =>
                    p.id === paymentId ? { ...p, status: 'captured' } : p,
                  ),
                };
                setBills((bs) =>
                  bs.map((b) =>
                    b.id === updated.id
                      ? {
                          ...b,
                          paidMinor: updated.paidMinor,
                          balanceMinor: updated.balanceMinor,
                          status: updated.status,
                          openCashPendingCount: 0,
                        }
                      : b,
                  ),
                );
                return updated;
              });
            }}
            onAdjustBill={(billId, kind, amountMinor, reason) => {
              setSelectedBill((prev) => {
                if (prev === null || prev.id !== billId) {
                  return prev;
                }
                const nextDisc = prev.discountMinor + amountMinor;
                const nextTotal = Math.max(prev.paidMinor, prev.totalMinor - amountMinor);
                const nextBal = Math.max(0, nextTotal - prev.paidMinor);
                const updated: BillView = {
                  ...prev,
                  discountMinor: nextDisc,
                  totalMinor: nextTotal,
                  balanceMinor: nextBal,
                  adjustments: [
                    ...prev.adjustments,
                    {
                      id: `adj-${prev.adjustments.length + 1}`,
                      kind,
                      amountMinor,
                      reason,
                      createdAt: new Date().toISOString(),
                    },
                  ],
                };
                setBills((bs) =>
                  bs.map((b) =>
                    b.id === billId
                      ? { ...b, totalMinor: updated.totalMinor, balanceMinor: updated.balanceMinor }
                      : b,
                  ),
                );
                return updated;
              });
            }}
            onRefundPayment={(paymentId, amountMinor) => {
              setSelectedBill((prev) => {
                if (prev === null) {
                  return null;
                }
                const nextPaid = Math.max(0, prev.paidMinor - amountMinor);
                const nextBal = Math.max(0, prev.totalMinor - nextPaid);
                const updated: BillView = {
                  ...prev,
                  paidMinor: nextPaid,
                  balanceMinor: nextBal,
                  status: nextPaid === 0 ? 'open' : 'partially_paid',
                  payments: prev.payments.map((p) =>
                    p.id === paymentId
                      ? { ...p, status: 'refunded', refundedMinor: p.refundedMinor + amountMinor }
                      : p,
                  ),
                };
                setBills((bs) =>
                  bs.map((b) =>
                    b.id === updated.id
                      ? {
                          ...b,
                          paidMinor: updated.paidMinor,
                          balanceMinor: updated.balanceMinor,
                          status: updated.status,
                        }
                      : b,
                  ),
                );
                return updated;
              });
            }}
          />
        ) : (
          <p>Role-gated console ready ({role}).</p>
        )}
      </main>
    </div>
  );
}
