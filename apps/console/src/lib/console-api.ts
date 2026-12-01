import type {
  AdminDealView,
  AdminReportResponse,
  AdminSettingsView,
  BillView,
  CashierReconciliation,
  CashierReconciliationRecord,
  EventEnvelope,
  KdsTicketView,
  ServiceRequestView,
  StaffActor,
  StaffOrderView,
  StaffReviewAlertView,
} from '@tableflow/shared';
import type { AdminAuditEntryView } from '../components/AdminDashboard.js';
import type { AdminCatalogCategory, AdminCatalogItem } from '../components/AdminMenuManager.js';
import type { CashierBillSummary } from '../components/CashierView.js';
import type { FloorTableView } from '../components/FloorEditor.js';
import type { KdsStationView } from '../components/KdsBoard.js';

export interface ConsoleAuthState {
  readonly accessToken: string;
  readonly expiresInSeconds: number;
  readonly actor: StaffActor;
}

export class ConsoleApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ConsoleApiError';
    this.status = status;
    if (code !== undefined) {
      this.code = code;
    }
  }
}

const STORAGE_KEY = 'tf_console_auth_v1';

export function getConsoleApiBaseUrl(
  envOverride?: Record<string, string | undefined>,
): string {
  const env =
    envOverride ?? (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const configured = env?.['VITE_API_URL'];
  if (typeof configured === 'string' && configured.length > 0) {
    return configured.replace(/\/+$/, '');
  }
  return 'http://localhost:4000';
}

export function loadStoredConsoleAuth(): ConsoleAuthState | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null || raw.length === 0) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<ConsoleAuthState>;
    if (typeof parsed.accessToken === 'string' && parsed.actor !== undefined) {
      return parsed as ConsoleAuthState;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveStoredConsoleAuth(auth: ConsoleAuthState): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(auth));
  } catch {
    // ignore storage quota errors
  }
}

export function clearStoredConsoleAuth(): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

async function consoleFetch<T>(
  path: string,
  options: RequestInit & { readonly token?: string | null } = {},
): Promise<T> {
  const { token, headers: rawHeaders, ...rest } = options;
  const headers = new Headers(rawHeaders);
  if (rest.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  if (token !== undefined && token !== null && token.length > 0) {
    headers.set('authorization', `Bearer ${token}`);
  }

  const res = await fetch(`${getConsoleApiBaseUrl()}${path}`, {
    ...rest,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let parsed: { detail?: string; message?: string; code?: string } = {};
    try {
      parsed = (await res.json()) as typeof parsed;
    } catch {
      parsed = {};
    }
    throw new ConsoleApiError(
      res.status,
      parsed.detail ?? parsed.message ?? `Request failed (${res.status})`,
      parsed.code,
    );
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export async function staffLogin(email: string, password: string): Promise<ConsoleAuthState> {
  const auth = await consoleFetch<ConsoleAuthState>('/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  saveStoredConsoleAuth(auth);
  return auth;
}

export async function staffLogout(token: string | null): Promise<void> {
  clearStoredConsoleAuth();
  await consoleFetch('/v1/auth/logout', {
    method: 'POST',
    token,
    body: JSON.stringify({}),
  }).catch(() => undefined);
}

export async function fetchFloorData(token: string): Promise<{
  readonly venueId: string;
  readonly tables: readonly FloorTableView[];
  readonly requests: readonly ServiceRequestView[];
}> {
  const [live, admin] = await Promise.all([
    consoleFetch<{
      venueId: string;
      tables: Array<{
        id: string;
        code: string;
        label: string;
        seats: number;
        shape: 'rect' | 'round';
        x: number;
        y: number;
        w: number;
        h: number;
        status: string;
        openRequestsCount: number;
        hasEscalatedRequest: boolean;
      }>;
      requests: readonly ServiceRequestView[];
    }>('/v1/floor/live', { token }),
    consoleFetch<{
      tables: Array<{ id: string; qrKeyVersion: number | null }>;
    }>('/v1/admin/floors', { token }).catch(() => ({ tables: [] })),
  ]);

  const qrMap = new Map(admin.tables.map((t) => [t.id, t.qrKeyVersion]));
  return {
    venueId: live.venueId,
    tables: live.tables.map((t) => ({
      ...t,
      qrKeyVersion: qrMap.get(t.id) ?? 1,
    })),
    requests: live.requests,
  };
}

export async function moveFloorTable(
  token: string,
  tableId: string,
  x: number,
  y: number,
): Promise<void> {
  await consoleFetch(`/v1/admin/tables/${encodeURIComponent(tableId)}`, {
    method: 'PATCH',
    token,
    body: JSON.stringify({ x, y }),
  });
}

export async function rotateTableQr(
  token: string,
  tableId: string,
): Promise<{ tableId: string; keyVersion: number; qrUrl: string }> {
  return consoleFetch(`/v1/admin/tables/${encodeURIComponent(tableId)}/qr/rotate`, {
    method: 'POST',
    token,
    body: JSON.stringify({}),
  });
}

export async function updateFloorTableStatus(
  token: string,
  tableId: string,
  status: string,
): Promise<void> {
  await consoleFetch(`/v1/tables/${encodeURIComponent(tableId)}/status`, {
    method: 'PATCH',
    token,
    body: JSON.stringify({ status }),
  });
}

export async function ackServiceRequest(token: string, requestId: string): Promise<void> {
  await consoleFetch(`/v1/service-requests/${encodeURIComponent(requestId)}/ack`, {
    method: 'POST',
    token,
    body: JSON.stringify({}),
  });
}

export async function resolveServiceRequest(token: string, requestId: string): Promise<void> {
  await consoleFetch(`/v1/service-requests/${encodeURIComponent(requestId)}/resolve`, {
    method: 'POST',
    token,
    body: JSON.stringify({}),
  });
}

export async function fetchOrders(token: string): Promise<readonly StaffOrderView[]> {
  const res = await consoleFetch<{ orders: readonly StaffOrderView[] }>('/v1/orders', { token });
  return res.orders;
}

export async function confirmOrder(
  token: string,
  orderId: string,
  holdCourses?: readonly number[],
): Promise<void> {
  await consoleFetch(`/v1/orders/${encodeURIComponent(orderId)}/confirm`, {
    method: 'POST',
    token,
    body: JSON.stringify(holdCourses !== undefined && holdCourses.length > 0 ? { holdCourses } : {}),
  });
}

export async function fireOrderCourse(
  token: string,
  orderId: string,
  course?: number,
): Promise<{ readonly course: number; readonly firedItemCount: number }> {
  return consoleFetch(`/v1/orders/${encodeURIComponent(orderId)}/courses/fire`, {
    method: 'POST',
    token,
    body: JSON.stringify(course !== undefined ? { course } : {}),
  });
}

export async function abandonTableSession(
  token: string,
  sessionId: string,
  reason: string,
): Promise<{ readonly sessionId: string; readonly status: 'abandoned'; readonly walkoutLossMinor: number }> {
  return consoleFetch(`/v1/sessions/${encodeURIComponent(sessionId)}/abandon`, {
    method: 'POST',
    token,
    body: JSON.stringify({ reason }),
  });
}

export async function mergeTableSessions(
  token: string,
  sourceSessionId: string,
  targetSessionId: string,
): Promise<{ readonly sourceSessionId: string; readonly targetSessionId: string }> {
  return consoleFetch(`/v1/sessions/${encodeURIComponent(sourceSessionId)}/merge`, {
    method: 'POST',
    token,
    body: JSON.stringify({ targetSessionId }),
  });
}

export async function rejectOrder(token: string, orderId: string, reason: string): Promise<void> {
  await consoleFetch(`/v1/orders/${encodeURIComponent(orderId)}/reject`, {
    method: 'POST',
    token,
    body: JSON.stringify({ reason }),
  });
}

export async function voidOrderItem(
  token: string,
  orderItemId: string,
  reason: string,
): Promise<void> {
  await consoleFetch(`/v1/order-items/${encodeURIComponent(orderItemId)}/void`, {
    method: 'POST',
    token,
    body: JSON.stringify({ reason }),
  });
}

export async function fetchKdsData(
  token: string,
  includeStations = true,
): Promise<{
  readonly venueId?: string;
  readonly stations?: readonly KdsStationView[];
  readonly tickets: readonly KdsTicketView[];
}> {
  if (!includeStations) {
    const tkRes = await consoleFetch<{ tickets: readonly KdsTicketView[] }>(
      '/v1/kds/tickets?expo=true&includeReady=true',
      { token },
    );
    return { tickets: tkRes.tickets };
  }
  const [stRes, tkRes] = await Promise.all([
    consoleFetch<{ venueId: string; stations: readonly KdsStationView[] }>('/v1/admin/stations', {
      token,
    }),
    consoleFetch<{ tickets: readonly KdsTicketView[] }>(
      '/v1/kds/tickets?expo=true&includeReady=true',
      { token },
    ),
  ]);
  return {
    venueId: stRes.venueId,
    stations: stRes.stations,
    tickets: tkRes.tickets,
  };
}

export async function transitionKdsItem(
  token: string,
  orderItemId: string,
  action: 'start-preparing' | 'bump' | 'recall' | 'serve',
): Promise<void> {
  await consoleFetch(`/v1/kds/items/${encodeURIComponent(orderItemId)}/${action}`, {
    method: 'POST',
    token,
    body: JSON.stringify({}),
  });
}

export async function fetchCashierData(token: string): Promise<{
  readonly bills: readonly CashierBillSummary[];
  readonly reviews: readonly StaffReviewAlertView[];
  readonly selectedBill: BillView | null;
  readonly reconciliation: CashierReconciliation | null;
}> {
  const [billsRes, reviewsRes, reconciliation] = await Promise.all([
    consoleFetch<{ items: readonly CashierBillSummary[] }>('/v1/bills', { token }),
    consoleFetch<{ reviews: readonly StaffReviewAlertView[] }>('/v1/reviews', { token }),
    consoleFetch<CashierReconciliation>('/v1/cashier/reconciliation', { token }).catch(() => null),
  ]);
  const firstId = billsRes.items[0]?.id;
  const selectedBill =
    firstId !== undefined
      ? await consoleFetch<BillView>(`/v1/bills/${encodeURIComponent(firstId)}`, { token })
      : null;
  return {
    bills: billsRes.items,
    reviews: reviewsRes.reviews,
    selectedBill,
    reconciliation,
  };
}

export async function submitCashierReconciliation(
  token: string,
  countedCashMinor: number,
  notes?: string,
): Promise<CashierReconciliationRecord> {
  return consoleFetch<CashierReconciliationRecord>('/v1/cashier/reconciliation', {
    method: 'POST',
    token,
    body: JSON.stringify({
      hours: 24,
      countedCashMinor,
      ...(notes !== undefined && notes.trim().length > 0 ? { notes: notes.trim() } : {}),
    }),
  });
}

export async function importAdminCatalogCsv(
  token: string,
  csv: string,
  venueId?: string,
): Promise<{ readonly venueId: string; readonly createdCount: number; readonly updatedCount: number }> {
  return consoleFetch('/v1/admin/catalog/import', {
    method: 'POST',
    token,
    body: JSON.stringify({
      csv,
      ...(venueId !== undefined ? { venueId } : {}),
    }),
  });
}

export async function fetchQrPdfSheetBlob(token: string, venueId?: string): Promise<Blob> {
  const query = venueId !== undefined ? `&venueId=${encodeURIComponent(venueId)}` : '';
  const res = await fetch(`${getConsoleApiBaseUrl()}/v1/admin/qr/sheet?format=pdf${query}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new ConsoleApiError(res.status, `Unable to fetch QR PDF (${res.status})`);
  }
  return res.blob();
}

export async function fetchBillDetail(token: string, billId: string): Promise<BillView> {
  return consoleFetch<BillView>(`/v1/bills/${encodeURIComponent(billId)}`, { token });
}

export async function captureCashPayment(
  token: string,
  paymentId: string,
  receivedAmountMinor?: number,
): Promise<BillView> {
  return consoleFetch<BillView>(
    `/v1/cashier/payments/${encodeURIComponent(paymentId)}/capture-cash`,
    {
      method: 'POST',
      token,
      body: JSON.stringify(receivedAmountMinor !== undefined ? { receivedAmountMinor } : {}),
    },
  );
}

export async function adjustBill(
  token: string,
  billId: string,
  kind: 'discount' | 'comp',
  amountMinor: number,
  reason: string,
): Promise<BillView> {
  return consoleFetch<BillView>(`/v1/cashier/bills/${encodeURIComponent(billId)}/adjust`, {
    method: 'POST',
    token,
    body: JSON.stringify({ kind, amountMinor, reason }),
  });
}

export async function refundPayment(
  token: string,
  paymentId: string,
  amountMinor: number,
  reason: string,
): Promise<{ bill: BillView }> {
  return consoleFetch(`/v1/cashier/payments/${encodeURIComponent(paymentId)}/refund`, {
    method: 'POST',
    token,
    body: JSON.stringify({ amountMinor, reason }),
  });
}

export async function fetchAdminData(token: string): Promise<{
  readonly venueId: string;
  readonly categories: readonly AdminCatalogCategory[];
  readonly items: readonly AdminCatalogItem[];
  readonly deals: readonly AdminDealView[];
  readonly settings: AdminSettingsView;
  readonly report: AdminReportResponse;
  readonly auditLogs: readonly AdminAuditEntryView[];
}> {
  const [menusRes, dealsRes, settingsRes, reportRes, auditRes] = await Promise.all([
    consoleFetch<{
      venueId: string;
      categories: readonly AdminCatalogCategory[];
      items: readonly AdminCatalogItem[];
    }>('/v1/admin/menus', { token }),
    consoleFetch<{ deals: readonly AdminDealView[] }>('/v1/admin/deals', { token }),
    consoleFetch<AdminSettingsView>('/v1/admin/settings', { token }),
    consoleFetch<AdminReportResponse>('/v1/admin/reports', { token }),
    consoleFetch<{ items: readonly AdminAuditEntryView[] }>('/v1/admin/audit?limit=30', { token }),
  ]);
  return {
    venueId: menusRes.venueId,
    categories: menusRes.categories,
    items: menusRes.items,
    deals: dealsRes.deals,
    settings: settingsRes,
    report: reportRes,
    auditLogs: auditRes.items,
  };
}

export async function toggleAdminItem86(
  token: string,
  itemId: string,
  isAvailable: boolean,
): Promise<void> {
  await consoleFetch(`/v1/admin/items/${encodeURIComponent(itemId)}/availability`, {
    method: 'PATCH',
    token,
    body: JSON.stringify({ isAvailable }),
  });
}

export async function createAdminItem(
  token: string,
  venueId: string,
  input: {
    nameEn: string;
    nameHi: string;
    categoryId: string;
    basePriceMinor: number;
    isVegetarian: boolean;
    spiceLevel: number;
  },
): Promise<{ id: string }> {
  return consoleFetch('/v1/admin/items', {
    method: 'POST',
    token,
    body: JSON.stringify({
      venueId,
      categoryId: input.categoryId,
      basePriceMinor: input.basePriceMinor,
      currency: 'INR',
      spiceLevel: input.spiceLevel,
      isVegetarian: input.isVegetarian,
      translations: [
        { locale: 'en', name: input.nameEn, description: '' },
        ...(input.nameHi.trim().length > 0
          ? [{ locale: 'hi', name: input.nameHi, description: '' }]
          : []),
      ],
      allergens: [],
    }),
  });
}

export async function createAdminDeal(
  token: string,
  venueId: string,
  deal: {
    readonly name: string;
    readonly type: AdminDealView['type'];
    readonly rule: Record<string, unknown>;
    readonly stackable: boolean;
    readonly priority: number;
  },
): Promise<AdminDealView> {
  return consoleFetch<AdminDealView>('/v1/admin/deals', {
    method: 'POST',
    token,
    body: JSON.stringify({
      venueId,
      name: deal.name,
      type: deal.type,
      rule: deal.rule,
      schedule: {},
      stackable: deal.stackable,
      priority: deal.priority,
      autoApply: true,
    }),
  });
}

export async function saveAdminSettings(
  token: string,
  settings: AdminSettingsView,
): Promise<AdminSettingsView> {
  return consoleFetch<AdminSettingsView>('/v1/admin/settings', {
    method: 'PATCH',
    token,
    body: JSON.stringify({
      venueId: settings.venueId,
      orderMode: settings.orderMode,
      wifiGate: settings.wifiGate,
      googlePlaceId: settings.googlePlaceId,
      features: settings.features,
    }),
  });
}

export async function syncConsoleRoom(
  token: string,
  room: string,
  sinceSeq: number,
): Promise<{ room: string; events: readonly EventEnvelope[] }> {
  return consoleFetch(
    `/v1/sync?room=${encodeURIComponent(room)}&sinceSeq=${encodeURIComponent(String(sinceSeq))}`,
    { token },
  );
}
