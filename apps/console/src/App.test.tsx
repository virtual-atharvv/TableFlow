import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import { ConsoleShell, getVisibleNavItems } from './App.js';

afterEach(() => {
  cleanup();
});

describe('ConsoleShell & AdminMenuManager', () => {
  it('filters navigation strictly by RBAC role permissions', () => {
    expect(getVisibleNavItems('kitchen').map((i) => i.path)).toEqual(['/orders', '/kds']);
    expect(getVisibleNavItems('waiter').map((i) => i.path)).toEqual([
      '/floor',
      '/orders',
      '/cashier',
    ]);
    expect(getVisibleNavItems('owner').map((i) => i.path)).toEqual([
      '/floor',
      '/orders',
      '/cashier',
      '/kds',
      '/admin',
    ]);
  });

  it('renders accessible landmark navigation with zero axe violations', async () => {
    const { container } = render(<ConsoleShell role="manager" activePath="/orders" />);
    expect(screen.getByRole('navigation', { name: 'Console navigation' })).toBeTruthy();
    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it('supports Admin 86 toggle, guest preview, and creating new dishes cleanly', async () => {
    const { container } = render(
      <ConsoleShell
        role="manager"
        activePath="/admin"
        initialCategories={[{ id: 'cat-1', name: 'Starters' }]}
        initialItems={[
          {
            id: 'item-1',
            category_id: 'cat-1',
            sku: 'ST-01',
            base_price_minor: 34500,
            currency: 'INR',
            spice_level: 2,
            is_vegetarian: true,
            is_available: true,
            translations: [
              { locale: 'en', name: 'Paneer Tikka', description: 'Charcoal cottage cheese' },
            ],
            allergens: [{ allergenCode: 'milk', level: 'contains' }],
          },
        ]}
      />,
    );

    const toggleBtn = screen.getByRole('button', { name: /86 \(Mark Out of Stock\)/i });
    fireEvent.click(toggleBtn);
    expect(screen.getByRole('button', { name: /Restore Available/i })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Preview as Guest/i }));
    expect(screen.getByText('Charcoal cottage cheese')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Dish name (English)'), {
      target: { value: 'Crispy Bhindi' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add Dish' }));
    expect(screen.getByText('Crispy Bhindi')).toBeTruthy();

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it('renders FloorEditor SVG map and rotates table QR key version cleanly', async () => {
    const { container } = render(
      <ConsoleShell
        role="manager"
        activePath="/floor"
        initialTables={[
          {
            id: 't1',
            code: 'T01',
            label: 'Table 1',
            seats: 4,
            shape: 'rect',
            x: 80,
            y: 80,
            w: 96,
            h: 84,
            status: 'free',
            qrKeyVersion: 1,
          },
        ]}
      />,
    );

    expect(screen.getByRole('img', { name: 'Interactive restaurant floor map' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Nudge Right (+20px)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rotate QR Key' }));
    expect(screen.getByText(/QR v2/)).toBeTruthy();

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it('supports StaffOrdersInbox confirm/fire, void RBAC guard, and order rejection cleanly', async () => {
    const { container } = render(
      <ConsoleShell
        role="waiter"
        activePath="/orders"
        initialOrders={[
          {
            id: '019372a1-0000-7000-8000-000000000810',
            venueId: '019372a1-0000-7000-8000-000000000010',
            sessionId: '019372a1-0000-7000-8000-000000000401',
            tableId: '019372a1-0000-7000-8000-000000000601',
            tableCode: 'T01',
            tableLabel: 'Table 1',
            number: '#0001',
            roundNo: 1,
            status: 'submitted',
            version: 1,
            subtotalMinor: 34500,
            taxMinor: 1725,
            totalMinor: 36225,
            currency: 'INR',
            placedAt: '2026-11-28T12:00:00.000Z',
            confirmedAt: null,
            rejectedReason: null,
            items: [
              {
                id: '019372a1-0000-7000-8000-000000000901',
                itemId: '019372a1-0000-7000-8000-000000000101',
                name: 'Paneer Tikka',
                variantName: null,
                qty: 1,
                unitPriceMinor: 34500,
                lineTotalMinor: 34500,
                taxRateBps: 500,
                taxInclusive: false,
                status: 'pending',
                requiresAgeCheck: false,
                allergens: ['milk'],
                notes: 'No onion',
                modifiers: [],
                stationId: '019372a1-0000-7000-8000-000000000701',
                stationName: 'Tandoor',
                course: 1,
                firedAt: null,
                voidReason: null,
              },
              {
                id: '019372a1-0000-7000-8000-000000000902',
                itemId: '019372a1-0000-7000-8000-000000000102',
                name: 'Masala Chai',
                variantName: null,
                qty: 1,
                unitPriceMinor: 9500,
                lineTotalMinor: 9500,
                taxRateBps: 500,
                taxInclusive: false,
                status: 'served',
                requiresAgeCheck: false,
                allergens: [],
                notes: null,
                modifiers: [],
                stationId: null,
                stationName: 'Beverages',
                course: 1,
                firedAt: null,
                voidReason: null,
              },
            ],
          },
        ]}
      />,
    );

    expect(screen.getByText(/1 awaiting confirmation/i)).toBeTruthy();
    expect(screen.getByText('Manager needed to void served')).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Rejection reason/i), {
      target: { value: '86 paneer today' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Fire/i }));
    expect(screen.getByText(/0 awaiting confirmation/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Void Paneer Tikka' }));
    expect(screen.getByText(/Tandoor · voided/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Floor' }));
    expect(screen.getByRole('img', { name: 'Interactive restaurant floor map' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Orders' }));

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it('renders dark-mode KdsBoard with allergy alert, overdue SLA timer, bump & recall + zero axe violations', async () => {
    const fired15MinsAgo = new Date(Date.now() - 900_000).toISOString();
    const { container } = render(
      <ConsoleShell
        role="manager"
        activePath="/kds"
        initialStations={[
          { id: '019372a1-0000-7000-8000-000000000701', name: 'Tandoor', color: '#ea580c' },
        ]}
        initialTickets={[
          {
            orderId: '019372a1-0000-7000-8000-000000000810',
            orderNumber: '#0004',
            roundNo: 1,
            tableCode: 'T03',
            tableLabel: 'Table 3',
            orderStatus: 'in_progress',
            earliestFiredAt: fired15MinsAgo,
            allergens: ['nuts', 'milk'],
            items: [
              {
                id: '019372a1-0000-7000-8000-000000000901',
                orderId: '019372a1-0000-7000-8000-000000000810',
                itemId: '019372a1-0000-7000-8000-000000000101',
                name: 'Murgh Malai Tikka',
                variantName: null,
                qty: 1,
                status: 'fired',
                stationId: '019372a1-0000-7000-8000-000000000701',
                stationName: 'Tandoor',
                course: 1,
                prepTargetS: 600,
                firedAt: fired15MinsAgo,
                readyAt: null,
                notes: 'No pistachio garnish',
                allergens: ['nuts', 'milk'],
                modifiers: ['Medium Spice'],
              },
            ],
          },
        ]}
      />,
    );

    expect(screen.getByText(/ALLERGY ALERT: NUTS, MILK/)).toBeTruthy();
    expect(screen.getByText(/OVERDUE/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tandoor' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expo (All Stations)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep Screen Awake' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bump Murgh Malai Tikka' }));
    expect(screen.getByRole('button', { name: 'Recall Murgh Malai Tikka' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Serve Murgh Malai Tikka' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Recall Murgh Malai Tikka' }));
    expect(screen.getByRole('button', { name: 'Bump Murgh Malai Tikka' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Bump Murgh Malai Tikka' }));
    fireEvent.click(screen.getByRole('button', { name: 'Serve Murgh Malai Tikka' }));

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it('handles live assistance calls (Acknowledge & Resolve) on FloorEditor cleanly', async () => {
    const { container } = render(
      <ConsoleShell
        role="waiter"
        activePath="/floor"
        initialTables={[
          {
            id: '019372a1-0000-7000-8000-000000000601',
            code: 'T01',
            label: 'Table 1',
            seats: 4,
            shape: 'rect',
            x: 80,
            y: 80,
            w: 96,
            h: 84,
            status: 'needs_help',
            qrKeyVersion: 1,
            openRequestsCount: 1,
            hasEscalatedRequest: true,
          },
        ]}
        initialRequests={[
          {
            id: '019372a1-0000-7000-8000-000000000950',
            venueId: '019372a1-0000-7000-8000-000000000010',
            sessionId: '019372a1-0000-7000-8000-000000000401',
            tableId: '019372a1-0000-7000-8000-000000000601',
            tableCode: 'T01',
            tableLabel: 'Table 1',
            sectionId: null,
            type: 'water',
            note: 'Cold water please',
            status: 'escalated',
            assigneeId: null,
            createdAt: '2026-11-28T12:00:00.000Z',
            acknowledgedAt: null,
            resolvedAt: null,
            ageSeconds: 210,
          },
        ]}
      />,
    );

    expect(screen.getByText('ESCALATED')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    expect(screen.getByText(/ACKNOWLEDGED/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    expect(screen.queryByText(/Active Assistance Requests/)).toBeNull();
    expect(screen.getByText(/OCCUPIED/)).toBeTruthy();

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it('supports CashierView cash capture, discounts, manager-only refunds, and passes axe check', async () => {
    const sampleBill = {
      id: '019372a1-0000-7000-8000-000000000701',
      venueId: '019372a1-0000-7000-8000-000000000010',
      sessionId: '019372a1-0000-7000-8000-000000000401',
      tableCode: 'T01',
      tableLabel: 'Table 1',
      version: 1,
      currency: 'INR',
      roundingPolicy: 'none' as const,
      taxMode: 'exclusive' as const,
      serviceChargeBps: 0,
      tipPresetsBps: [500, 1000],
      tipDefaultBps: 500,
      paymentMethodsEnabled: ['card', 'cash'],
      subtotalMinor: 50000,
      discountMinor: 0,
      serviceChargeMinor: 0,
      taxMinor: 2500,
      tipMinor: 0,
      roundingMinor: 0,
      totalMinor: 52500,
      paidMinor: 0,
      balanceMinor: 52500,
      status: 'open' as const,
      lines: [],
      adjustments: [],
      payments: [
        {
          id: '019372a1-0000-7000-8000-000000000801',
          participantId: null,
          method: 'cash' as const,
          provider: 'manual',
          amountMinor: 52500,
          tipMinor: 0,
          refundedMinor: 0,
          status: 'awaiting_cash' as const,
          createdAt: '2026-11-28T12:00:00.000Z',
          capturedAt: null,
        },
      ],
    };

    // Cashier role cannot comp or refund, but can discount & confirm cash
    const cashierRender = render(
      <ConsoleShell
        role="cashier"
        activePath="/cashier"
        initialBills={[
          {
            id: sampleBill.id,
            tableCode: 'T01',
            tableLabel: 'Table 1',
            currency: 'INR',
            totalMinor: 52500,
            paidMinor: 0,
            balanceMinor: 52500,
            status: 'open',
            openCashPendingCount: 1,
          },
        ]}
        initialSelectedBill={sampleBill}
      />,
    );
    expect(screen.queryByText(/Comp \(Manager\)/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Table 1 · Rem/ }));
    fireEvent.change(screen.getByLabelText('Adjustment'), { target: { value: 'discount' } });
    fireEvent.change(screen.getByLabelText(/Amount \(INR\)/), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText(/^Reason$/), { target: { value: 'Promo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply Adjustment' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Cash Collected' }));
    expect(screen.queryByRole('button', { name: /Refund Full/i })).toBeNull();

    const axeCashier = await axe.run(cashierRender.container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(axeCashier.violations).toEqual([]);
    cleanup();

    // Manager role CAN comp and CAN refund captured payments
    const managerRender = render(
      <ConsoleShell
        role="manager"
        activePath="/cashier"
        initialBills={[
          {
            id: sampleBill.id,
            tableCode: 'T01',
            tableLabel: 'Table 1',
            currency: 'INR',
            totalMinor: 52500,
            paidMinor: 52500,
            balanceMinor: 0,
            status: 'paid',
            openCashPendingCount: 0,
          },
        ]}
        initialSelectedBill={{
          ...sampleBill,
          paidMinor: 52500,
          balanceMinor: 0,
          status: 'paid',
          payments: sampleBill.payments.map((p) => ({
            ...p,
            status: 'captured' as const,
            capturedAt: '2026-11-28T12:05:00.000Z',
          })),
        }}
        initialReviews={[
          {
            id: '019372a1-0000-7000-8000-000000000902',
            sessionId: sampleBill.sessionId,
            tableCode: 'T01',
            tableLabel: 'Table 1',
            rating: 2,
            comment: 'Dal lukewarm',
            sharedToGoogleClicked: false,
            urgent: true,
            createdAt: '2026-11-28T12:10:00.000Z',
            privateFeedback: [
              {
                id: '019372a1-0000-7000-8000-000000000903',
                category: 'food',
                message: 'Please reheat starter platters',
                contactOk: true,
                createdAt: '2026-11-28T12:11:00.000Z',
              },
            ],
          },
        ]}
      />,
    );
    fireEvent.change(screen.getByLabelText('Refund reason'), { target: { value: 'Cold food' } });
    fireEvent.click(screen.getByRole('button', { name: /Refund Full/i }));
    expect(screen.getByText(/Status: OPEN/)).toBeTruthy();
    expect(screen.getByText(/URGENT · CAN WE MAKE IT RIGHT\?/)).toBeTruthy();
    expect(screen.getByText(/Please reheat starter platters/)).toBeTruthy();

    const axeManager = await axe.run(managerRender.container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(axeManager.violations).toEqual([]);
  });

  it('supports Phase P10 Admin Deals Simulator, Reports CSV export, Settings & Audit filtering with zero axe violations', async () => {
    const { container } = render(
      <ConsoleShell
        role="owner"
        activePath="/admin"
        initialCategories={[{ id: 'cat-1', name: 'Beverages' }]}
        initialDeals={[
          {
            id: '019372a1-0000-7000-8000-000000000990',
            venueId: '019372a1-0000-7000-8000-000000000010',
            name: 'Happy Hour 20%',
            type: 'happy_hour_price',
            rule: { category: 'Beverages', percentOff: 20 },
            schedule: { always: true },
            stackable: true,
            priority: 2,
            activeFrom: null,
            activeTo: null,
            autoApply: true,
          },
        ]}
        initialReport={{
          venueId: '019372a1-0000-7000-8000-000000000010',
          currency: 'INR',
          windowDays: 30,
          generatedAt: '2026-11-28T12:00:00.000Z',
          summary: {
            grossSalesMinor: 245000,
            capturedRevenueMinor: 245000,
            tipsMinor: 12500,
            discountsMinor: 5000,
            refundsMinor: 0,
            compsMinor: 0,
            ordersCount: 14,
            closedBillsCount: 12,
            avgCheckMinor: 20417,
            abandonedBillsCount: 0,
            tableTurnsCount: 12,
          },
          paymentMix: [{ method: 'card', count: 10, totalMinor: 200000 }],
          dailySales: [{ day: '2026-11-28', ordersCount: 14, revenueMinor: 245000 }],
          topItems: [{ itemId: 'i1', name: 'Masala Chai', qtySold: 22, revenueMinor: 209000 }],
          speedOfService: { avgAcceptSeconds: 18, avgTicketSeconds: 310, avgWaiterAckSeconds: 24 },
          reviews: { count: 4, avgRating: 4.5, urgentCount: 1 },
          engagement: { loyaltyAccountsCount: 9, redemptionsCount: 3, gameRoomsCount: 6 },
        }}
        initialAuditLogs={[
          {
            id: '019372a1-0000-7000-8000-000000000991',
            actorId: null,
            actorType: 'user',
            action: 'deal.create',
            entity: 'deal',
            entityId: '019372a1-0000-7000-8000-000000000990',
            createdAt: '2026-11-28T10:00:00.000Z',
          },
          {
            id: '019372a1-0000-7000-8000-000000000992',
            actorId: null,
            actorType: 'user',
            action: 'settings.update',
            entity: 'venue',
            entityId: '019372a1-0000-7000-8000-000000000010',
            createdAt: '2026-11-28T11:00:00.000Z',
          },
        ]}
      />,
    );

    // 1. Deals & Simulator
    fireEvent.click(screen.getByRole('tab', { name: 'Deals & Simulator' }));
    fireEvent.change(screen.getByLabelText('Deal name'), { target: { value: 'Festive ₹50 Off' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Deal' }));
    expect(await screen.findByText(/Festive ₹50 Off/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Run Deal Simulator' }));
    expect(screen.getByText(/Final Subtotal:/)).toBeTruthy();

    // 2. Reports & CSV
    fireEvent.click(screen.getByRole('tab', { name: 'Reports & CSV' }));
    expect(screen.getByText(/Venue Analytics/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(screen.getByText(/CSV report exported/)).toBeTruthy();

    // 3. Settings & Flags
    fireEvent.click(screen.getByRole('tab', { name: 'Settings & Flags' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Venue Settings' }));
    expect(await screen.findByText(/Settings saved and audited/)).toBeTruthy();

    // 4. Audit Log filtering
    fireEvent.click(screen.getByRole('tab', { name: 'Audit Log' }));
    fireEvent.change(screen.getByLabelText('Filter Action'), { target: { value: 'settings' } });
    expect(screen.getByText(/settings\.update/)).toBeTruthy();
    expect(screen.queryByText(/deal\.create/)).toBeNull();

    const axeAdmin = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(axeAdmin.violations).toEqual([]);
  });

  it('supports Course Hold/Fire, Walk-out ABANDONED, Cashier EOD Cash Reconciliation, CSV Import & QR PDF sheet UI controls cleanly', async () => {
    // 1. Orders inbox: Hold Course 2+ -> Fire Next Course -> Mark Walk-out
    const multiCourseOrder = {
      id: '019372a1-0000-7000-8000-000000000555',
      venueId: '019372a1-0000-7000-8000-000000000010',
      sessionId: '019372a1-0000-7000-8000-000000000444',
      tableId: '019372a1-0000-7000-8000-000000000031',
      tableCode: 'T01',
      tableLabel: 'Table 1',
      number: 'ORD-0555',
      roundNo: 1,
      version: 1,
      status: 'submitted' as const,
      currency: 'INR',
      subtotalMinor: 40000,
      taxMinor: 2000,
      totalMinor: 42000,
      placedAt: '2026-11-30T08:00:00.000Z',
      confirmedAt: null,
      rejectedReason: null,
      items: [
        {
          id: 'oi-c1',
          itemId: 'i1',
          name: 'Soup',
          variantName: null,
          qty: 1,
          unitPriceMinor: 15000,
          lineTotalMinor: 15000,
          notes: null,
          taxRateBps: 500,
          taxInclusive: false,
          requiresAgeCheck: false,
          modifiers: [],
          allergens: [],
          status: 'pending' as const,
          stationId: 'st-1',
          stationName: 'Hot Kitchen',
          course: 1,
          firedAt: null,
          voidReason: null,
        },
        {
          id: 'oi-c2',
          itemId: 'i2',
          name: 'Dessert',
          variantName: null,
          qty: 1,
          unitPriceMinor: 25000,
          lineTotalMinor: 25000,
          notes: null,
          taxRateBps: 500,
          taxInclusive: false,
          requiresAgeCheck: false,
          modifiers: [],
          allergens: [],
          status: 'pending' as const,
          stationId: 'st-2',
          stationName: 'Cold',
          course: 2,
          firedAt: null,
          voidReason: null,
        },
      ],
    };

    const ordersView = render(
      <ConsoleShell activePath="/orders" role="manager" initialOrders={[multiCourseOrder]} />,
    );
    fireEvent.click(screen.getByLabelText('Hold Course 2+'));
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Fire/ }));
    expect(screen.getByRole('button', { name: 'Fire Next Course' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fire Next Course' }));
    expect(screen.queryByRole('button', { name: 'Fire Next Course' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mark Walk-out' }));
    expect(screen.queryByText(/ORD-0555/)).toBeNull();
    ordersView.unmount();

    // 2. Cashier EOD cash variance submission
    const cashierView = render(<ConsoleShell activePath="/cashier" role="cashier" />);
    fireEvent.change(screen.getByLabelText('Counted cash in rupees'), { target: { value: '125.50' } });
    fireEvent.change(screen.getByLabelText('Reconciliation notes'), { target: { value: 'Till checked' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit EOD Cash Count' }));
    expect(screen.getByText(/Last count variance:/)).toBeTruthy();
    cashierView.unmount();

    // 3. Floor QR PDF button & Admin Menu CSV import
    const floorView = render(
      <ConsoleShell
        activePath="/floor"
        role="manager"
        initialTables={[
          {
            id: 't1',
            code: 'T01',
            label: 'Table 1',
            seats: 4,
            shape: 'rect',
            x: 10,
            y: 10,
            w: 80,
            h: 80,
            status: 'free',
            qrKeyVersion: 1,
          },
        ]}
      />,
    );
    expect(screen.getByRole('button', { name: 'Download QR PDF Sheet' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Download QR PDF Sheet' }));
    floorView.unmount();

    render(<ConsoleShell activePath="/admin" role="manager" initialItems={[]} initialCategories={[{ id: 'c1', name: 'Mains' }]} />);
    fireEvent.change(screen.getByLabelText(/Bulk Import Menu CSV/), {
      target: { value: 'sku,name,base_price_minor\nC1,Dal,12000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import CSV' }));
    expect(await screen.findByText(/Imported 0 created, 0 updated/)).toBeTruthy();
  });
});
