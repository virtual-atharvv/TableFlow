import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  hasPermission,
  Permission,
  type AdminDealView,
  type AdminReportResponse,
  type AdminSettingsView,
  type BillView,
  type CashierReconciliation,
  type EventEnvelope,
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
import { SetupWizard } from './components/SetupWizard.js';
import {
  abandonTableSession,
  ackServiceRequest,
  adjustBill,
  captureCashPayment,
  confirmOrder,
  createAdminDeal,
  createAdminItem,
  fetchAdminData,
  fetchBillDetail,
  fetchCashierData,
  fetchFloorData,
  fetchKdsData,
  fetchOrders,
  fetchQrPdfSheetBlob,
  fireOrderCourse,
  getConsoleApiBaseUrl,
  importAdminCatalogCsv,
  loadStoredConsoleAuth,
  moveFloorTable,
  refundPayment,
  rejectOrder,
  submitCashierReconciliation,
  resolveServiceRequest,
  rotateTableQr,
  saveAdminSettings,
  staffLogin,
  staffLogout,
  syncConsoleRoom,
  toggleAdminItem86,
  transitionKdsItem,
  updateFloorTableStatus,
  voidOrderItem,
  type ConsoleAuthState,
} from './lib/console-api.js';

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

function resolveInitialPath(fallback: ConsoleNavItem['path'], live: boolean): ConsoleNavItem['path'] {
  if (!live || typeof window === 'undefined') {
    return fallback;
  }
  const p = window.location.pathname;
  const match = CONSOLE_NAV_ITEMS.find((item) => item.path === p);
  return match?.path ?? fallback;
}

function computeRealtimeRooms(venueId: string, role: Role): readonly string[] {
  const rooms: string[] = [];
  if (hasPermission(role, Permission.ORDER_VIEW)) {
    rooms.push(`venue:${venueId}:orders`, `venue:${venueId}:floor`);
  } else if (hasPermission(role, Permission.TABLE_MANAGE)) {
    rooms.push(`venue:${venueId}:floor`);
  }
  if (hasPermission(role, Permission.ITEM_BUMP) || hasPermission(role, Permission.ITEM_SERVE)) {
    rooms.push(`venue:${venueId}:expo`);
  }
  if (hasPermission(role, Permission.MENU_EDIT) || hasPermission(role, Permission.ITEM_86)) {
    rooms.push(`venue:${venueId}:menu`);
  }
  return rooms;
}

export function ConsoleShell({
  role: propRole = 'owner',
  activePath: initialPath = '/orders',
  live = false,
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
  readonly live?: boolean;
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
  const [auth, setAuth] = useState<ConsoleAuthState | null>(() =>
    live ? loadStoredConsoleAuth() : null,
  );
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);

  const role: Role = live && auth !== null ? auth.actor.role : propRole;
  const navItems = useMemo(() => getVisibleNavItems(role), [role]);

  const [activePath, setActivePath] = useState<ConsoleNavItem['path']>(() =>
    resolveInitialPath(initialPath, live),
  );
  const [venueId, setVenueId] = useState<string | null>(() => auth?.actor.venueId ?? null);
  const [apiError, setApiError] = useState<string | null>(null);

  const [items, setItems] = useState<readonly AdminCatalogItem[]>(initialItems);
  const [categories, setCategories] = useState<readonly AdminCatalogCategory[]>(initialCategories);
  const [tables, setTables] = useState<readonly FloorTableView[]>(initialTables);
  const [orders, setOrders] = useState<readonly StaffOrderView[]>(initialOrders);
  const [tickets, setTickets] = useState<readonly KdsTicketView[]>(initialTickets);
  const [stations, setStations] = useState<readonly KdsStationView[]>(initialStations);
  const [requests, setRequests] = useState<readonly ServiceRequestView[]>(initialRequests);
  const [bills, setBills] = useState<readonly CashierBillSummary[]>(initialBills);
  const [selectedBill, setSelectedBill] = useState<BillView | null>(initialSelectedBill);
  const [reviews, setReviews] = useState<readonly StaffReviewAlertView[]>(initialReviews);
  const [reconciliation, setReconciliation] = useState<CashierReconciliation | null>(null);
  const [deals, setDeals] = useState<readonly AdminDealView[]>(initialDeals);
  const [settings, setSettings] = useState<AdminSettingsView | undefined>(initialSettings);
  const [report, setReport] = useState<AdminReportResponse | undefined>(initialReport);
  const [auditLogs, setAuditLogs] = useState<readonly AdminAuditEntryView[]>(initialAuditLogs);

  const lastSeqRef = useRef<Record<string, number>>({});
  const lastEventTsByPathRef = useRef<Partial<Record<ConsoleNavItem['path'], string>>>({});
  const stationsLoadedRef = useRef(initialStations.length > 0);
  const activePathRef = useRef<ConsoleNavItem['path']>(activePath);
  activePathRef.current = activePath;
  const refreshInFlightRef = useRef(false);
  const pendingRefreshRef = useRef<{
    token: string;
    targetRole: Role;
    targetPath: ConsoleNavItem['path'];
  } | null>(null);

  useEffect(() => {
    if (!live || auth === null) {
      return;
    }
    const allowed = navItems.some((i) => i.path === activePath);
    if (!allowed && navItems[0] !== undefined) {
      setActivePath(navItems[0].path);
    }
  }, [activePath, auth, live, navItems]);

  const shouldRefreshPathForEvent = (
    targetPath: ConsoleNavItem['path'],
    eventType: EventEnvelope['type'],
  ): boolean => {
    if (targetPath === '/kds') {
      return (
        eventType.startsWith('kds.ticket.') ||
        eventType.startsWith('order.item.') ||
        eventType === 'order.rejected' ||
        eventType === 'order.cancelled' ||
        eventType === 'menu.availability_changed'
      );
    }
    if (targetPath === '/floor') {
      return (
        eventType.startsWith('table.') ||
        eventType.startsWith('session.') ||
        eventType.startsWith('service_request.') ||
        eventType.startsWith('order.') ||
        eventType.startsWith('bill.') ||
        eventType.startsWith('payment.')
      );
    }
    if (targetPath === '/orders') {
      return (
        eventType.startsWith('order.') ||
        eventType.startsWith('kds.ticket.') ||
        eventType.startsWith('table.') ||
        eventType.startsWith('session.') ||
        eventType.startsWith('menu.')
      );
    }
    if (targetPath === '/cashier') {
      return (
        eventType.startsWith('bill.') ||
        eventType.startsWith('payment.') ||
        eventType.startsWith('order.') ||
        eventType.startsWith('receipt.') ||
        eventType.startsWith('session.')
      );
    }
    return (
      eventType.startsWith('menu.') ||
      eventType.startsWith('payment.') ||
      eventType.startsWith('order.') ||
      eventType.startsWith('bill.')
    );
  };

  const refreshLiveData = useCallback(
    async (token: string, targetRole: Role, targetPath: ConsoleNavItem['path']) => {
      if (refreshInFlightRef.current) {
        pendingRefreshRef.current = { token, targetRole, targetPath };
        return;
      }
      refreshInFlightRef.current = true;
      try {
        setApiError(null);
        if (targetPath === '/floor' && hasPermission(targetRole, Permission.ORDER_VIEW)) {
          const f = await fetchFloorData(token);
          setVenueId(f.venueId);
          setTables(f.tables);
          setRequests(f.requests);
          return;
        }
        if (targetPath === '/orders' && hasPermission(targetRole, Permission.ORDER_VIEW)) {
          const o = await fetchOrders(token);
          setOrders(o);
          return;
        }
        if (targetPath === '/kds' && hasPermission(targetRole, Permission.ITEM_BUMP)) {
          const k = await fetchKdsData(token, !stationsLoadedRef.current);
          if (k.venueId !== undefined) {
            setVenueId((prev) => prev ?? k.venueId ?? null);
          }
          if (k.stations !== undefined) {
            stationsLoadedRef.current = true;
            setStations(k.stations);
          }
          setTickets(k.tickets);
          return;
        }
        if (targetPath === '/cashier' && hasPermission(targetRole, Permission.BILL_VIEW)) {
          const c = await fetchCashierData(token);
          setBills(c.bills);
          setReviews(c.reviews);
          setSelectedBill(c.selectedBill);
          setReconciliation(c.reconciliation);
          return;
        }
        if (targetPath === '/admin' && hasPermission(targetRole, Permission.MENU_EDIT)) {
          const a = await fetchAdminData(token);
          setVenueId((prev) => prev ?? a.venueId);
          setCategories(a.categories);
          setItems(a.items);
          setDeals(a.deals);
          setSettings(a.settings);
          setReport(a.report);
          setAuditLogs(a.auditLogs);
        }
      } catch (err) {
        setApiError(err instanceof Error ? err.message : 'Unable to load console data');
      } finally {
        refreshInFlightRef.current = false;
        const pending = pendingRefreshRef.current;
        if (pending !== null) {
          pendingRefreshRef.current = null;
          void refreshLiveData(pending.token, pending.targetRole, pending.targetPath);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!live || auth === null) {
      return;
    }
    void refreshLiveData(auth.accessToken, auth.actor.role, activePath);
  }, [activePath, auth, live, refreshLiveData]);

  useEffect(() => {
    if (!live || auth === null || venueId === null) {
      return;
    }
    const rooms = computeRealtimeRooms(venueId, auth.actor.role);
    const socket: Socket = io(getConsoleApiBaseUrl(), {
      auth: { token: auth.accessToken },
      transports: ['websocket'],
      autoConnect: true,
    });

    const catchUp = async () => {
      for (const room of rooms) {
        try {
          const res = await syncConsoleRoom(
            auth.accessToken,
            room,
            lastSeqRef.current[room] ?? 0,
          );
          const maxSeq = res.events.reduce((m, ev) => Math.max(m, ev.seq), 0);
          if (maxSeq > 0) {
            lastSeqRef.current[room] = maxSeq;
          }
        } catch {
          // ignore per-room catch-up failure
        }
      }
      await refreshLiveData(auth.accessToken, auth.actor.role, activePathRef.current);
    };

    socket.on('connect', () => {
      for (const room of rooms) {
        socket.emit('room:join', room);
      }
      void catchUp();
    });

    socket.on('event', (ev: EventEnvelope) => {
      lastSeqRef.current[ev.room] = Math.max(lastSeqRef.current[ev.room] ?? 0, ev.seq);
      const currentPath = activePathRef.current;
      if (!shouldRefreshPathForEvent(currentPath, ev.type)) {
        return;
      }
      if (typeof ev.ts === 'string' && ev.ts.length > 0) {
        const rawOrderId = ev.payload['orderId'];
        const orderKey = typeof rawOrderId === 'string' ? rawOrderId : '';
        const dedupeKey = `${ev.ts}:${orderKey}`;
        if (lastEventTsByPathRef.current[currentPath] === dedupeKey) {
          return;
        }
        lastEventTsByPathRef.current[currentPath] = dedupeKey;
      }
      void refreshLiveData(auth.accessToken, auth.actor.role, currentPath);
    });

    return () => {
      socket.disconnect();
    };
  }, [auth, live, refreshLiveData, venueId]);

  const selectPath = (path: ConsoleNavItem['path']) => {
    setActivePath(path);
    if (live && typeof window !== 'undefined') {
      window.history.pushState(null, '', path);
    }
    onNavigate?.(path);
  };

  const runLiveAction = async (fn: (token: string) => Promise<void>) => {
    if (auth === null) {
      return;
    }
    try {
      setApiError(null);
      await fn(auth.accessToken);
      await refreshLiveData(auth.accessToken, auth.actor.role, activePath);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Operation failed');
    }
  };

  const handleLoginSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginError(null);
    try {
      const loggedIn = await staffLogin(loginEmail.trim(), loginPassword);
      setAuth(loggedIn);
      setVenueId(loggedIn.actor.venueId);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setLoginBusy(false);
    }
  };

  if (live && auth === null) {
    return (
      <div
        style={{
          minHeight: '100vh',
          backgroundColor: 'var(--tf-color-surface)',
          color: 'var(--tf-color-text)',
          fontFamily: 'system-ui, sans-serif',
          display: 'grid',
          placeItems: 'center',
          padding: '24px',
        }}
      >
        <main
          style={{
            width: '100%',
            maxWidth: '400px',
            padding: '24px',
            borderRadius: '12px',
            border: '1px solid var(--tf-color-border)',
          }}
        >
          <h1 style={{ marginTop: 0 }}>Staff Sign In</h1>
          <form onSubmit={(e) => { void handleLoginSubmit(e); }} style={{ display: 'grid', gap: '12px' }}>
            <div>
              <label htmlFor="console-login-email" style={{ display: 'block', marginBottom: '4px' }}>
                Staff Email
              </label>
              <input
                id="console-login-email"
                type="email"
                required
                value={loginEmail}
                onChange={(e) => { setLoginEmail(e.target.value); }}
                style={{ width: '100%', padding: '10px', minHeight: '44px', boxSizing: 'border-box' }}
              />
            </div>
            <div>
              <label htmlFor="console-login-password" style={{ display: 'block', marginBottom: '4px' }}>
                Password
              </label>
              <input
                id="console-login-password"
                type="password"
                required
                value={loginPassword}
                onChange={(e) => { setLoginPassword(e.target.value); }}
                style={{ width: '100%', padding: '10px', minHeight: '44px', boxSizing: 'border-box' }}
              />
            </div>
            {loginError !== null ? (
              <div role="alert" style={{ color: '#991b1b', fontWeight: 600 }}>
                {loginError}
              </div>
            ) : null}
            <Button type="submit" variant="primary" loading={loginBusy}>
              Sign In
            </Button>
          </form>
        </main>
      </div>
    );
  }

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
          gap: '12px',
          flexWrap: 'wrap',
          padding: '12px 16px',
          borderBottom: '1px solid var(--tf-color-border)',
        }}
      >
        <strong>TableFlow Console</strong>
        <nav aria-label="Console navigation" style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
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
          {live && auth !== null ? (
            <Button
              variant="secondary"
              onClick={() => {
                void staffLogout(auth.accessToken).then(() => {
                  setAuth(null);
                  setVenueId(null);
                });
              }}
            >
              Sign Out ({auth.actor.name})
            </Button>
          ) : null}
        </nav>
      </header>
      <main style={{ padding: '24px' }}>
        {apiError !== null ? (
          <div
            role="alert"
            style={{
              marginBottom: '14px',
              padding: '10px 14px',
              borderRadius: '8px',
              backgroundColor: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#991b1b',
            }}
          >
            {apiError}
          </div>
        ) : null}
        <h1>{navItems.find((i) => i.path === activePath)?.label ?? 'Console'}</h1>
        {live && auth !== null ? (
          <SetupWizard
            role={role}
            tablesCount={tables.length}
            itemsCount={items.length}
            paymentMethodsEnabled={settings?.paymentMethodsEnabled ?? []}
            onNavigate={(path) => {
              selectPath(path);
            }}
            onOpenQrPdfSheet={() => {
              void runLiveAction(async (t) => {
                const blob = await fetchQrPdfSheetBlob(t, venueId ?? undefined);
                if (typeof window !== 'undefined' && typeof URL.createObjectURL === 'function') {
                  const url = URL.createObjectURL(blob);
                  window.open(url, '_blank', 'noopener,noreferrer');
                }
              });
            }}
          />
        ) : null}
        {activePath === '/floor' && hasPermission(role, Permission.TABLE_MANAGE) ? (
          <FloorEditor
            tables={tables}
            requests={requests}
            onMoveTable={(tableId, x, y) => {
              if (live) {
                return runLiveAction((t) => moveFloorTable(t, tableId, x, y));
              }
              setTables((prev) => prev.map((t) => (t.id === tableId ? { ...t, x, y } : t)));
              return undefined;
            }}
            onRotateQr={(tableId) => {
              if (live) {
                return runLiveAction(async (t) => {
                  await rotateTableQr(t, tableId);
                });
              }
              setTables((prev) =>
                prev.map((t) =>
                  t.id === tableId ? { ...t, qrKeyVersion: (t.qrKeyVersion ?? 1) + 1 } : t,
                ),
              );
              return undefined;
            }}
            onAckRequest={(reqId) => {
              if (live) {
                void runLiveAction((t) => ackServiceRequest(t, reqId));
                return;
              }
              setRequests((prev) =>
                prev.map((r) => (r.id === reqId ? { ...r, status: 'acknowledged' } : r)),
              );
            }}
            onResolveRequest={(reqId) => {
              if (live) {
                void runLiveAction((t) => resolveServiceRequest(t, reqId));
                return;
              }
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
              if (live) {
                void runLiveAction((t) => updateFloorTableStatus(t, tableId, status));
                return;
              }
              setTables((prev) => prev.map((t) => (t.id === tableId ? { ...t, status } : t)));
            }}
            onOpenQrPdfSheet={() => {
              if (live) {
                void runLiveAction(async (t) => {
                  const blob = await fetchQrPdfSheetBlob(t, venueId ?? undefined);
                  if (typeof window !== 'undefined' && typeof URL.createObjectURL === 'function') {
                    const url = URL.createObjectURL(blob);
                    window.open(url, '_blank', 'noopener,noreferrer');
                  }
                });
              }
            }}
          />
        ) : activePath === '/admin' && hasPermission(role, Permission.MENU_EDIT) ? (
          <AdminDashboard
            role={role}
            items={items}
            categories={categories}
            initialDeals={deals}
            initialSettings={settings}
            initialReport={report}
            initialAuditLogs={auditLogs}
            onToggle86={(itemId, nextAvail) => {
              if (live) {
                return runLiveAction((t) => toggleAdminItem86(t, itemId, nextAvail));
              }
              setItems((prev) =>
                prev.map((it) => (it.id === itemId ? { ...it, is_available: nextAvail } : it)),
              );
              return undefined;
            }}
            onCreateItem={(input) => {
              if (live && venueId !== null) {
                return runLiveAction(async (t) => {
                  await createAdminItem(t, venueId, input);
                });
              }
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
              return undefined;
            }}
            onCreateDeal={(deal) => {
              if (live && auth !== null && venueId !== null) {
                return createAdminDeal(auth.accessToken, venueId, deal).then(async (created) => {
                  await refreshLiveData(auth.accessToken, auth.actor.role, activePath);
                  return created;
                });
              }
              return undefined;
            }}
            onSaveSettings={(nextSettings) => {
              if (live) {
                return runLiveAction(async (t) => {
                  await saveAdminSettings(t, nextSettings);
                });
              }
              return undefined;
            }}
            onImportCsv={(csv) => {
              if (live && auth !== null) {
                return importAdminCatalogCsv(auth.accessToken, csv, venueId ?? undefined).then(
                  async (res) => {
                    await refreshLiveData(auth.accessToken, auth.actor.role, activePath);
                    return { createdCount: res.createdCount, updatedCount: res.updatedCount };
                  },
                );
              }
              return Promise.resolve({ createdCount: 0, updatedCount: 0 });
            }}
          />
        ) : activePath === '/orders' && hasPermission(role, Permission.ORDER_VIEW) ? (
          <StaffOrdersInbox
            role={role}
            orders={orders}
            onConfirmOrder={(orderId, holdCourses) => {
              if (live) {
                void runLiveAction((t) => confirmOrder(t, orderId, holdCourses));
                return;
              }
              const holdSet = new Set(holdCourses ?? []);
              setOrders((prev) =>
                prev.map((o) =>
                  o.id === orderId
                    ? {
                        ...o,
                        status: o.items.some((it) => it.status === 'pending' && !holdSet.has(it.course))
                          ? 'in_progress'
                          : 'confirmed',
                        items: o.items.map((it) =>
                          it.status === 'pending' && !holdSet.has(it.course)
                            ? { ...it, status: 'fired' }
                            : it,
                        ),
                      }
                    : o,
                ),
              );
            }}
            onFireNextCourse={(orderId) => {
              if (live) {
                void runLiveAction(async (t) => {
                  await fireOrderCourse(t, orderId);
                });
                return;
              }
              setOrders((prev) =>
                prev.map((o) => {
                  if (o.id !== orderId) return o;
                  const nextCourse = o.items
                    .filter((i) => i.status === 'pending')
                    .reduce((m, i) => Math.min(m, i.course), Number.POSITIVE_INFINITY);
                  return {
                    ...o,
                    status: 'in_progress',
                    items: o.items.map((it) =>
                      it.status === 'pending' && it.course === nextCourse
                        ? { ...it, status: 'fired' }
                        : it,
                    ),
                  };
                }),
              );
            }}
            onAbandonSession={(sessionId, reason) => {
              if (live) {
                void runLiveAction(async (t) => {
                  await abandonTableSession(t, sessionId, reason);
                });
                return;
              }
              setOrders((prev) => prev.filter((o) => o.sessionId !== sessionId));
            }}
            onRejectOrder={(orderId, reason) => {
              if (live) {
                void runLiveAction((t) => rejectOrder(t, orderId, reason));
                return;
              }
              setOrders((prev) =>
                prev.map((o) =>
                  o.id === orderId ? { ...o, status: 'rejected', rejectedReason: reason } : o,
                ),
              );
            }}
            onVoidItem={(orderItemId, reason) => {
              if (live) {
                void runLiveAction((t) => voidOrderItem(t, orderItemId, reason));
                return;
              }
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
            stations={stations}
            onStartPreparing={(orderItemId) => {
              if (live) {
                void runLiveAction((t) => transitionKdsItem(t, orderItemId, 'start-preparing'));
                return;
              }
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
              if (live) {
                void runLiveAction((t) => transitionKdsItem(t, orderItemId, 'bump'));
                return;
              }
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
              if (live) {
                void runLiveAction((t) => transitionKdsItem(t, orderItemId, 'recall'));
                return;
              }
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
              if (live) {
                void runLiveAction((t) => transitionKdsItem(t, orderItemId, 'serve'));
                return;
              }
              setTickets((prev) =>
                prev.map((t) => ({
                  ...t,
                  items: t.items.map((it) =>
                    it.id === orderItemId ? { ...it, status: 'served' } : it,
                  ),
                })),
              );
            }}
            onMark86={(itemId) => {
              if (live) {
                void runLiveAction((t) => toggleAdminItem86(t, itemId, false));
              }
            }}
          />
        ) : activePath === '/cashier' && hasPermission(role, Permission.BILL_VIEW) ? (
          <CashierView
            role={role}
            bills={bills}
            selectedBill={selectedBill}
            reviews={reviews}
            reconciliation={reconciliation}
            onSelectBill={(billId) => {
              if (live && auth !== null) {
                void fetchBillDetail(auth.accessToken, billId)
                  .then((b) => {
                    setSelectedBill(b);
                  })
                  .catch((err: unknown) => {
                    setApiError(err instanceof Error ? err.message : 'Unable to load bill');
                  });
              }
            }}
            onCaptureCash={(paymentId, receivedAmountMinor) => {
              if (live) {
                void runLiveAction(async (t) => {
                  const updated = await captureCashPayment(t, paymentId, receivedAmountMinor);
                  setSelectedBill(updated);
                });
                return;
              }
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
              if (live) {
                void runLiveAction(async (t) => {
                  const updated = await adjustBill(t, billId, kind, amountMinor, reason);
                  setSelectedBill(updated);
                });
                return;
              }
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
            onRefundPayment={(paymentId, amountMinor, reason) => {
              if (live) {
                void runLiveAction(async (t) => {
                  const res = await refundPayment(t, paymentId, amountMinor, reason);
                  setSelectedBill(res.bill);
                });
                return;
              }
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
            onSubmitReconciliation={(countedCashMinor, notes) => {
              if (live) {
                void runLiveAction(async (t) => {
                  const rec = await submitCashierReconciliation(t, countedCashMinor, notes);
                  setReconciliation((prev) =>
                    prev !== null
                      ? { ...prev, latestReconciliation: rec }
                      : {
                          venueId: rec.venueId,
                          from: rec.fromAt,
                          to: rec.toAt,
                          totalsByMethod: [],
                          expectedCashMinor: rec.expectedCashMinor,
                          openCashPendingMinor: 0,
                          totalCapturedMinor: 0,
                          totalTipMinor: 0,
                          totalRefundedMinor: 0,
                          latestReconciliation: rec,
                        },
                  );
                });
                return;
              }
              const nowIso = new Date().toISOString();
              setReconciliation({
                venueId: 'local',
                from: nowIso,
                to: nowIso,
                totalsByMethod: [],
                expectedCashMinor: 0,
                openCashPendingMinor: 0,
                totalCapturedMinor: 0,
                totalTipMinor: 0,
                totalRefundedMinor: 0,
                latestReconciliation: {
                  id: 'recon-local',
                  venueId: 'local',
                  submittedByUserId: 'local',
                  fromAt: nowIso,
                  toAt: nowIso,
                  expectedCashMinor: 0,
                  countedCashMinor,
                  varianceMinor: countedCashMinor,
                  notes: notes ?? null,
                  createdAt: nowIso,
                },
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
