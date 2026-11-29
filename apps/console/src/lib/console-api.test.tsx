import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConsoleShell } from '../App.js';
import {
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
  getConsoleApiBaseUrl,
  loadStoredConsoleAuth,
  moveFloorTable,
  refundPayment,
  rejectOrder,
  resolveServiceRequest,
  rotateTableQr,
  saveAdminSettings,
  saveStoredConsoleAuth,
  staffLogin,
  staffLogout,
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
    expect(getConsoleApiBaseUrl()).toBe('http://localhost:4000');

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
  });
});
