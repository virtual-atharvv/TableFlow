import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConsoleShell } from '../App.js';
import {
  abandonTableSession,
  ackServiceRequest,
  adjustBill,
  captureCashPayment,
  clearStoredConsoleAuth,
  confirmOrder,
  ConsoleApiError,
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
  mergeTableSessions,
  moveFloorTable,
  refundPayment,
  rejectOrder,
  resolveServiceRequest,
  rotateTableQr,
  saveAdminSettings,
  saveStoredConsoleAuth,
  staffLogin,
  staffLogout,
  submitCashierReconciliation,
  syncConsoleRoom,
  toggleAdminItem86,
  transitionKdsItem,
  updateFloorTableStatus,
  voidOrderItem,
  type ConsoleAuthState,
} from './console-api.js';

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => ({
    on: vi.fn(),
    emit: vi.fn(),
    disconnect: vi.fn(),
  })),
}));

afterEach(() => {
  cleanup();
  clearStoredConsoleAuth();
  vi.restoreAllMocks();
});

beforeEach(() => {
  clearStoredConsoleAuth();
});

describe('console-api client & ConsoleShell live mode', () => {
  it('manages storage and executes console REST endpoints with error handling', async () => {
    expect(getConsoleApiBaseUrl({})).toBe('http://localhost:4000');
    expect(getConsoleApiBaseUrl({ VITE_API_URL: 'http://127.0.0.1:4000/' })).toBe(
      'http://127.0.0.1:4000',
    );
    expect(getConsoleApiBaseUrl()).toMatch(/^https?:\/\//);

    const authSample: ConsoleAuthState = {
      accessToken: 'tok-1',
      expiresInSeconds: 900,
      actor: {
        kind: 'staff',
        userId: '11111111-1111-7111-8111-111111111111',
        tenantId: '22222222-2222-7222-8222-222222222222',
        venueId: '33333333-3333-7333-8333-333333333333',
        role: 'owner',
        email: 'owner@spiceco.local',
        name: 'Aarav',
        permissions: [],
      },
    };
    expect(loadStoredConsoleAuth()).toBeNull();
    saveStoredConsoleAuth(authSample);
    expect(loadStoredConsoleAuth()?.actor.email).toBe('owner@spiceco.local');

    window.localStorage.setItem('tf_console_auth_v1', '{bad-json');
    expect(loadStoredConsoleAuth()).toBeNull();

    const okJson = (data: unknown, status = 200) =>
      new Response(status === 204 ? null : JSON.stringify(data), {
        status,
        headers: { 'content-type': 'application/json' },
      });

    const toUrl = (input: RequestInfo | URL): string =>
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = toUrl(input);
      if (url.endsWith('/v1/auth/login')) {
        return okJson(authSample);
      }
      if (url.endsWith('/v1/auth/logout')) {
        return okJson(null, 204);
      }
      if (url.endsWith('/v1/floor/live')) {
        return okJson({
          venueId: authSample.actor.venueId,
          tables: [
            {
              id: 't1',
              code: 'T01',
              label: 'Table 1',
              seats: 4,
              shape: 'rect',
              x: 10,
              y: 20,
              w: 96,
              h: 84,
              status: 'free',
              openRequestsCount: 0,
              hasEscalatedRequest: false,
            },
          ],
          requests: [],
        });
      }
      if (url.endsWith('/v1/admin/floors')) {
        return okJson({ tables: [{ id: 't1', qrKeyVersion: 2 }] });
      }
      if (url.endsWith('/v1/orders')) {
        return okJson({ orders: [] });
      }
      if (url.endsWith('/v1/admin/stations')) {
        return okJson({ venueId: authSample.actor.venueId, stations: [] });
      }
      if (url.includes('/v1/kds/tickets')) {
        return okJson({ tickets: [] });
      }
      if (url.endsWith('/v1/bills')) {
        return okJson({
          items: [
            {
              id: 'b1',
              tableCode: 'T01',
              tableLabel: 'Table 1',
              currency: 'INR',
              totalMinor: 1000,
              paidMinor: 0,
              balanceMinor: 1000,
              status: 'open',
              openCashPendingCount: 0,
            },
          ],
        });
      }
      if (url.endsWith('/v1/reviews')) {
        return okJson({ reviews: [] });
      }
      if (url.endsWith('/v1/bills/b1') || url.includes('/cashier/')) {
        return okJson({ id: 'b1', bill: { id: 'b1' } });
      }
      if (url.endsWith('/v1/admin/menus')) {
        return okJson({ venueId: authSample.actor.venueId, categories: [], items: [] });
      }
      if (url.endsWith('/v1/admin/deals')) {
        return okJson({ deals: [], id: 'd1' });
      }
      if (url.endsWith('/v1/admin/settings')) {
        return okJson({
          venueId: authSample.actor.venueId,
          currency: 'INR',
          orderMode: 'staff_confirm',
          wifiGate: 'always',
          googlePlaceId: null,
          features: {},
        });
      }
      if (url.endsWith('/v1/admin/reports')) {
        return okJson({ windowDays: 30, currency: 'INR', summary: {}, speedOfService: {}, reviews: {} });
      }
      if (url.includes('/v1/admin/audit')) {
        return okJson({ items: [] });
      }
      if (url.includes('/fail')) {
        return okJson({ detail: 'Forbidden action', code: 'AUTH_FORBIDDEN' }, 403);
      }
      return okJson({ ok: true, updated: true, events: [], room: 'r1', keyVersion: 3, qrUrl: 'u' });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const logged = await staffLogin('owner@spiceco.local', 'TableFlowDevPass123!');
    expect(logged.accessToken).toBe('tok-1');

    const floor = await fetchFloorData('tok-1');
    expect(floor.tables[0]?.qrKeyVersion).toBe(2);
    await moveFloorTable('tok-1', 't1', 30, 40);
    await rotateTableQr('tok-1', 't1');
    await updateFloorTableStatus('tok-1', 't1', 'free');
    await ackServiceRequest('tok-1', 'r1');
    await resolveServiceRequest('tok-1', 'r1');

    expect(await fetchOrders('tok-1')).toEqual([]);
    await confirmOrder('tok-1', 'o1');
    await rejectOrder('tok-1', 'o1', 'Sold out');
    await voidOrderItem('tok-1', 'oi1', 'Mistake');

    const kds = await fetchKdsData('tok-1');
    expect(kds.stations).toEqual([]);
    await transitionKdsItem('tok-1', 'oi1', 'bump');

    const cashier = await fetchCashierData('tok-1');
    expect(cashier.bills).toHaveLength(1);
    await fetchBillDetail('tok-1', 'b1');
    await captureCashPayment('tok-1', 'p1');
    await adjustBill('tok-1', 'b1', 'discount', 100, 'comp');
    await refundPayment('tok-1', 'p1', 100, 'return');

    const admin = await fetchAdminData('tok-1');
    expect(admin.categories).toEqual([]);
    await toggleAdminItem86('tok-1', 'i1', false);
    await createAdminItem('tok-1', 'v1', {
      nameEn: 'Chai',
      nameHi: 'चाय',
      categoryId: 'c1',
      basePriceMinor: 9500,
      isVegetarian: true,
      spiceLevel: 0,
    });
    await createAdminDeal('tok-1', 'v1', {
      name: '10% Off',
      type: 'percent',
      rule: { percent: 10 },
      stackable: true,
      priority: 1,
    });
    await saveAdminSettings('tok-1', {
      venueId: 'v1',
      slug: 'spiceco',
      name: 'Spice & Co',
      timezone: 'Asia/Kolkata',
      defaultLocale: 'en',
      supportedLocales: ['en', 'hi'],
      currency: 'INR',
      brandTheme: {},
      receiptFooter: null,
      googlePlaceId: null,
      features: {},
      orderMode: 'staff_confirm',
      sessionJoinMode: 'open',
      maxOpenOrdersPerSession: 10,
      orderCooldownS: 15,
      serviceChargeBps: 0,
      tipPresetsBps: [500],
      tipDefaultBps: 500,
      taxMode: 'exclusive',
      rounding: 'none',
      wifiGate: 'always',
      idleSessionMinutes: 180,
      paymentMethodsEnabled: ['card'],
    });
    await syncConsoleRoom('tok-1', 'venue:v1:orders', 0);
    await confirmOrder('tok-1', 'ord-1', [2]);
    await fireOrderCourse('tok-1', 'ord-1', 2);
    await abandonTableSession('tok-1', 'sess-1', 'Walked out');
    await mergeTableSessions('tok-1', 'sess-1', 'sess-2');
    await submitCashierReconciliation('tok-1', 15000, 'Shift close');
    await importAdminCatalogCsv('tok-1', 'sku,name,base_price_minor\nS1,Tea,5000');

    fetchMock.mockResolvedValueOnce(new Response('%PDF-1.4\n%%EOF\n', { status: 200 }));
    const pdfBlob = await fetchQrPdfSheetBlob('tok-1', 'v1');
    expect(pdfBlob.size).toBeGreaterThan(5);

    fetchMock.mockResolvedValueOnce(new Response('', { status: 403 }));
    await expect(fetchQrPdfSheetBlob('tok-1')).rejects.toBeInstanceOf(ConsoleApiError);

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'Denied', code: 'AUTH_FORBIDDEN' }), { status: 403 }),
    );
    await expect(confirmOrder('tok-1', 'bad')).rejects.toBeInstanceOf(ConsoleApiError);

    await staffLogout('tok-1');
    expect(loadStoredConsoleAuth()).toBeNull();
  });

  it('renders Staff Sign In when ConsoleShell is in live mode and transitions after login', async () => {
    const authSample: ConsoleAuthState = {
      accessToken: 'tok-live',
      expiresInSeconds: 900,
      actor: {
        kind: 'staff',
        userId: '11111111-1111-7111-8111-111111111111',
        tenantId: '22222222-2222-7222-8222-222222222222',
        venueId: '33333333-3333-7333-8333-333333333333',
        role: 'waiter',
        email: 'waiter1@spiceco.local',
        name: 'Riya',
        permissions: ['order:view', 'order:confirm', 'table:manage', 'bill:view'],
      },
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/v1/auth/login')) {
        return new Response(JSON.stringify(authSample), { status: 200 });
      }
      if (url.endsWith('/v1/floor/live')) {
        return new Response(JSON.stringify({ venueId: authSample.actor.venueId, tables: [], requests: [] }), { status: 200 });
      }
      if (url.endsWith('/v1/orders')) {
        return new Response(JSON.stringify({ orders: [] }), { status: 200 });
      }
      if (url.endsWith('/v1/bills')) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (url.endsWith('/v1/reviews')) {
        return new Response(JSON.stringify({ reviews: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ tables: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    render(<ConsoleShell live />);
    expect(screen.getByRole('heading', { name: 'Staff Sign In' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Staff Email'), { target: { value: 'waiter1@spiceco.local' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'TableFlowDevPass123!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Sign Out \(Riya\)/i })).toBeTruthy();
    });

    // Sign out cleanly transitions back to login screen
    fireEvent.click(screen.getByRole('button', { name: /Sign Out \(Riya\)/i }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Staff Sign In' })).toBeTruthy();
    });
  });

  it('handles non-JSON errors, login failure feedback, and live WebSocket event handlers in ConsoleShell', async () => {
    const handlers: Record<string, (arg?: unknown) => void> = {};
    const emitMock = vi.fn();
    const { io } = await import('socket.io-client');
    vi.mocked(io).mockImplementation(
      () =>
        ({
          on: (ev: string, fn: (arg?: unknown) => void) => {
            handlers[ev] = fn;
          },
          emit: emitMock,
          disconnect: vi.fn(),
        }) as unknown as ReturnType<typeof io>,
    );

    const authSample: ConsoleAuthState = {
      accessToken: 'tok-mgr',
      expiresInSeconds: 900,
      actor: {
        kind: 'staff',
        userId: '11111111-1111-7111-8111-111111111111',
        tenantId: '22222222-2222-7222-8222-222222222222',
        venueId: '33333333-3333-7333-8333-333333333333',
        role: 'owner',
        email: 'owner@spiceco.local',
        name: 'Aarav',
        permissions: [
          'order:view',
          'order:confirm',
          'table:manage',
          'bill:view',
          'menu:edit',
          'item:bump',
        ],
      },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/v1/auth/login')) {
        return new Response(JSON.stringify(authSample), { status: 200 });
      }
      if (url.endsWith('/v1/floor/live')) {
        return new Response(JSON.stringify({ venueId: authSample.actor.venueId, tables: [], requests: [] }), { status: 200 });
      }
      if (url.endsWith('/v1/orders')) {
        return new Response(JSON.stringify({ orders: [] }), { status: 200 });
      }
      if (url.includes('/v1/kds/tickets')) {
        return new Response(JSON.stringify({ tickets: [] }), { status: 200 });
      }
      if (url.endsWith('/v1/admin/stations')) {
        return new Response(JSON.stringify({ stations: [] }), { status: 200 });
      }
      if (url.endsWith('/v1/bills')) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (url.endsWith('/v1/reviews')) {
        return new Response(JSON.stringify({ reviews: [] }), { status: 200 });
      }
      if (url.endsWith('/v1/admin/menus')) {
        return new Response(JSON.stringify({ venueId: authSample.actor.venueId, categories: [], items: [] }), { status: 200 });
      }
      if (url.endsWith('/v1/admin/deals')) return new Response(JSON.stringify({ deals: [] }), { status: 200 });
      if (url.endsWith('/v1/admin/settings')) {
        return new Response(JSON.stringify({ venueId: authSample.actor.venueId, name: 'Spice', tipPresetsBps: [500], paymentMethodsEnabled: ['card'] }), { status: 200 });
      }
      if (url.endsWith('/v1/admin/reports')) {
        return new Response(JSON.stringify({ totalRevenueMinor: 0, totalOrders: 0, tipTotalMinor: 0, avgOrderMinor: 0, topItems: [] }), { status: 200 });
      }
      if (url.includes('/v1/admin/audit')) return new Response(JSON.stringify({ items: [] }), { status: 200 });
      if (url.includes('/v1/sync')) return new Response(JSON.stringify({ events: [{ seq: 5 }] }), { status: 200 });
      return new Response(JSON.stringify({}), { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // Non-JSON 502 error branch in consoleFetch
    fetchMock.mockResolvedValueOnce(new Response('bad-gateway', { status: 502 }));
    await expect(staffLogin('bad@example.com', 'wrong')).rejects.toThrow(/Request failed \(502\)/);

    render(<ConsoleShell live />);
    fireEvent.change(screen.getByLabelText('Staff Email'), { target: { value: 'owner@spiceco.local' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'TableFlowDevPass123!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    await waitFor(() => {
      expect(handlers['connect']).toBeDefined();
    });

    handlers['connect']?.();
    expect(emitMock).toHaveBeenCalled();

    // Exercise navigation tabs and live event refresh branches
    handlers['event']?.({ type: 'service_request.created', room: `venue:${authSample.actor.venueId}:floor`, seq: 6 });
    fireEvent.click(screen.getByRole('button', { name: /^Orders$/ }));
    handlers['event']?.({ type: 'order.submitted', room: `venue:${authSample.actor.venueId}:orders`, seq: 7 });
    fireEvent.click(screen.getByRole('button', { name: /^KDS$/ }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([u]) => typeof u === 'string' && u.includes('/v1/kds/tickets')),
      ).toBe(true);
    });
    const countKdsCalls = () =>
      fetchMock.mock.calls.filter(([u]) => typeof u === 'string' && u.includes('/v1/kds/tickets'))
        .length;
    const kdsCallsBeforeBurst = countKdsCalls();
    handlers['event']?.({
      type: 'table.status_changed',
      room: `venue:${authSample.actor.venueId}:floor`,
      seq: 8,
      ts: '2026-11-30T17:00:00.000Z',
      payload: { orderId: 'o-1' },
    });
    handlers['event']?.({
      type: 'order.item.fired',
      room: `venue:${authSample.actor.venueId}:orders`,
      seq: 9,
      ts: '2026-11-30T17:00:00.000Z',
      payload: { orderId: 'o-1' },
    });
    handlers['event']?.({
      type: 'kds.ticket.created',
      room: `venue:${authSample.actor.venueId}:expo`,
      seq: 10,
      ts: '2026-11-30T17:00:00.000Z',
      payload: { orderId: 'o-1' },
    });
    await waitFor(() => {
      expect(countKdsCalls()).toBe(kdsCallsBeforeBurst + 1);
    });
    handlers['event']?.({
      type: 'kds.ticket.created',
      room: `venue:${authSample.actor.venueId}:expo`,
      seq: 11,
      ts: '2026-11-30T17:00:01.000Z',
      payload: { orderId: 'o-2' },
    });
    await waitFor(() => {
      expect(countKdsCalls()).toBe(kdsCallsBeforeBurst + 2);
    });
    fireEvent.click(screen.getByRole('button', { name: /^Cashier$/ }));
    handlers['event']?.({ type: 'bill.updated', room: `venue:${authSample.actor.venueId}:orders`, seq: 12 });
    fireEvent.click(screen.getByRole('button', { name: /^Admin$/ }));
    handlers['event']?.({ type: 'menu.availability_changed', room: `venue:${authSample.actor.venueId}:menu`, seq: 13 });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
  });
});
