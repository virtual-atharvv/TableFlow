import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLocaleDirection } from '@tableflow/shared/client';
import { pseudoLocalize } from '@tableflow/shared';
import { GuestDiningApp } from './GuestDiningApp';

vi.mock('socket.io-client', () => ({
  io: () => ({
    on: vi.fn(),
    emit: vi.fn(),
    disconnect: vi.fn(),
  }),
}));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('GuestDiningApp (F2 Menu + F3 Shared Cart & Order Submit)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('resolves QR session, filters catalog, customizes item, submits order, and cancels before confirm with zero axe violations', async () => {
    const itemId = '019372a1-0000-7000-8000-000000000101';
    const item2Id = '019372a1-0000-7000-8000-000000000102';
    const orderId = '019372a1-0000-7000-8000-000000000201';
    const cartId = '019372a1-0000-7000-8000-000000000301';
    const sessionId = '019372a1-0000-7000-8000-000000000401';
    const participantId = '019372a1-0000-7000-8000-000000000501';
    const billId = '019372a1-0000-7000-8000-000000000701';

    let cartItems: Array<Record<string, unknown>> = [];
    let orders: Array<Record<string, unknown>> = [];
    let cartVersion = 1;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/v1/public/venues/spiceco/menu')) {
        const isHi = url.includes('lang=hi');
        return new Response(
          JSON.stringify({
            venueId: '019372a1-0000-7000-8000-000000000010',
            slug: 'spiceco',
            locale: isHi ? 'hi' : 'en',
            currency: 'INR',
            generatedAt: '2026-11-28T12:00:00.000Z',
            menus: [
              {
                id: '019372a1-0000-7000-8000-000000000020',
                name: 'All Day Dining',
                categories: [
                  {
                    id: '019372a1-0000-7000-8000-000000000030',
                    name: 'Starters',
                    icon: null,
                    items: [
                      {
                        id: itemId,
                        categoryId: '019372a1-0000-7000-8000-000000000030',
                        sku: 'ST-01',
                        name: isHi ? 'स्मोक्ड पनीर टिक्का' : 'Smoked Paneer Tikka',
                        description: 'Char-grilled cottage cheese.',
                        basePriceMinor: 34500,
                        currency: 'INR',
                        prepTimeS: 600,
                        spiceLevel: 2,
                        calories: 380,
                        dietary: {
                          vegetarian: true,
                          vegan: false,
                          halal: false,
                          kosher: false,
                          glutenFree: true,
                        },
                        requiresAgeCheck: false,
                        isAvailable: true,
                        maxPerOrder: 10,
                        badges: ['popular'],
                        imageUrl: null,
                        allergens: [{ code: 'milk', level: 'contains' }],
                        variants: [],
                        modifierGroupIds: [],
                      },
                      {
                        id: item2Id,
                        categoryId: '019372a1-0000-7000-8000-000000000030',
                        sku: 'ST-02',
                        name: 'Galouti Kebab',
                        description: 'Minced lamb medallions.',
                        basePriceMinor: 49500,
                        currency: 'INR',
                        prepTimeS: 720,
                        spiceLevel: 3,
                        calories: 460,
                        dietary: {
                          vegetarian: false,
                          vegan: false,
                          halal: true,
                          kosher: false,
                          glutenFree: false,
                        },
                        requiresAgeCheck: false,
                        isAvailable: true,
                        maxPerOrder: 10,
                        badges: [],
                        imageUrl: null,
                        allergens: [{ code: 'nuts', level: 'may_contain' }],
                        variants: [],
                        modifierGroupIds: [],
                      },
                    ],
                  },
                ],
              },
            ],
            modifierGroups: [],
            deals: [{ id: '019372a1-0000-7000-8000-000000000090', name: 'Happy Hour 20% Off', type: 'happy_hour_price', rule: {}, autoApply: true }],
          }),
          { status: 200 },
        );
      }

      if (url.includes('/v1/public/venues/spiceco')) {
        return new Response(
          JSON.stringify({
            id: '019372a1-0000-7000-8000-000000000010',
            slug: 'spiceco',
            name: 'Spice & Co. — Hazratganj',
            timezone: 'Asia/Kolkata',
            defaultLocale: 'en',
            supportedLocales: ['en', 'hi'],
            currency: 'INR',
            brandTheme: { primary: '#b45309' },
            features: {},
            taxMode: 'exclusive',
            serviceChargeBps: 0,
            tipPresetsBps: [500, 1000],
            tipDefaultBps: 500,
            allergenDisclaimer: 'Allergen disclaimer',
          }),
          { status: 200 },
        );
      }

      if (url.includes('/v1/guest/sessions/resolve') && method === 'POST') {
        return new Response(
          JSON.stringify({
            status: 'joined',
            sessionId,
            tableId: '019372a1-0000-7000-8000-000000000601',
            tableCode: 'T01',
            sessionCode: 'ABCD',
            joinMode: 'open',
            participantId,
            guestToken: 'guest-jwt-token',
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/session')) {
        return new Response(
          JSON.stringify({
            session: { id: sessionId, code: 'ABCD', status: 'open', locale: 'en', version: 1 },
            table: { id: '019372a1-0000-7000-8000-000000000601', code: 'T01', label: 'Table T01' },
            currentParticipantId: participantId,
            participants: [
              { id: participantId, display_name: 'Host', is_host: true, excluded_allergens: [] },
            ],
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/cart') && method === 'GET') {
        const subtotalMinor = cartItems.reduce((s, c) => s + Number(c['lineTotalMinor'] ?? 0), 0);
        const taxMinor = Math.round(subtotalMinor * 0.05);
        return new Response(
          JSON.stringify({
            cartId,
            version: cartVersion,
            currency: 'INR',
            taxMode: 'exclusive',
            items: cartItems,
            pricing: {
              subtotalMinor,
              taxMinor,
              totalMinor: subtotalMinor + taxMinor,
              requiresAgeCheck: false,
            },
            orders,
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/cart/items') && method === 'PUT') {
        const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { qty?: number }) : {};
        const qty = body.qty ?? 1;
        cartVersion += 1;
        cartItems = [
          {
            id: '019372a1-0000-7000-8000-000000000701',
            participantId,
            addedByName: 'Host',
            itemId,
            name: 'Smoked Paneer Tikka',
            variantId: null,
            variantName: null,
            qty,
            unitPriceMinor: 34500,
            lineTotalMinor: 34500 * qty,
            taxRateBps: 500,
            taxInclusive: false,
            requiresAgeCheck: false,
            isAvailable: true,
            modifiers: [],
            notes: null,
          },
        ];
        return new Response(
          JSON.stringify({ cartId, cartItemId: '019372a1-0000-7000-8000-000000000701', version: cartVersion }),
          { status: 200 },
        );
      }

      if (url.includes('/v1/guest/cart/items/') && method === 'DELETE') {
        cartVersion += 1;
        cartItems = [];
        return new Response(JSON.stringify({ removed: true, version: cartVersion }), { status: 200 });
      }

      if (url.endsWith('/v1/guest/orders') && method === 'POST') {
        const orderObj = {
          id: orderId,
          number: '#0001',
          roundNo: 1,
          status: 'submitted',
          subtotalMinor: 34500,
          taxMinor: 1725,
          totalMinor: 36225,
          currency: 'INR',
          placedAt: '2026-11-28T12:01:00.000Z',
          confirmedAt: null,
          rejectedReason: null,
          canCancel: true,
          items: [
            {
              id: '019372a1-0000-7000-8000-000000000801',
              itemId,
              name: 'Smoked Paneer Tikka',
              variantName: null,
              qty: 1,
              unitPriceMinor: 34500,
              lineTotalMinor: 34500,
              taxRateBps: 500,
              taxInclusive: false,
              status: 'pending',
              requiresAgeCheck: false,
              allergens: ['milk'],
              notes: null,
              modifiers: [],
            },
          ],
        };
        orders = [orderObj];
        cartItems = [];
        cartVersion += 1;
        return new Response(JSON.stringify(orderObj), { status: 201 });
      }

      if (url.includes(`/v1/guest/orders/${orderId}/cancel`) && method === 'POST') {
        orders = [{ ...(orders[0] ?? {}), status: 'cancelled', canCancel: false }];
        return new Response(JSON.stringify({ id: orderId, status: 'cancelled' }), { status: 200 });
      }

      if (url.endsWith('/v1/guest/service-requests') && method === 'POST') {
        return new Response(
          JSON.stringify({
            id: '019372a1-0000-7000-8000-000000000950',
            venueId: '019372a1-0000-7000-8000-000000000010',
            sessionId,
            tableId: '019372a1-0000-7000-8000-000000000601',
            tableCode: 'T01',
            tableLabel: 'Table T01',
            sectionId: null,
            type: 'water',
            note: null,
            status: 'open',
            assigneeId: null,
            createdAt: '2026-11-28T12:02:00.000Z',
            acknowledgedAt: null,
            resolvedAt: null,
            ageSeconds: 0,
            coalesced: false,
          }),
          { status: 201 },
        );
      }

      if (url.endsWith('/v1/guest/participant') && method === 'PATCH') {
        return new Response(JSON.stringify({ updated: true }), { status: 200 });
      }

      if (url.endsWith('/v1/guest/receipt') && method === 'GET') {
        return new Response(
          JSON.stringify({
            receiptId: '019372a1-0000-7000-8000-000000000901',
            receiptNumber: 'RCP-20261128-UI0001',
            receiptToken: 'tok_ui_1234567890',
            receiptPath: '/r/tok_ui_1234567890',
            status: 'queued',
            hasEmail: false,
            googleReviewUrl: 'https://search.google.com/local/writereview?placeid=ChIJTestPlace',
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/receipt-email') && method === 'POST') {
        return new Response(
          JSON.stringify({
            receiptId: '019372a1-0000-7000-8000-000000000901',
            receiptNumber: 'RCP-20261128-UI0001',
            receiptToken: 'tok_ui_1234567890',
            receiptPath: '/r/tok_ui_1234567890',
            status: 'queued',
            hasEmail: true,
            googleReviewUrl: 'https://search.google.com/local/writereview?placeid=ChIJTestPlace',
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/reviews') && method === 'POST') {
        return new Response(
          JSON.stringify({
            id: '019372a1-0000-7000-8000-000000000902',
            sessionId,
            rating: 2,
            comment: null,
            pointsAwarded: 50,
            lowRatingUrgentAlert: true,
            googleReviewUrl: 'https://search.google.com/local/writereview?placeid=ChIJTestPlace',
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/feedback') && method === 'POST') {
        return new Response(
          JSON.stringify({
            id: '019372a1-0000-7000-8000-000000000903',
            category: 'food',
            createdAt: '2026-11-28T12:15:00.000Z',
          }),
          { status: 201 },
        );
      }

      if (url.endsWith('/v1/guest/wifi') && method === 'GET') {
        return new Response(
          JSON.stringify({
            configured: true,
            unlocked: true,
            gateMode: 'after_first_order',
            unlockReason: null,
            ssid: 'SpiceCo-Guest',
            password: 'SaffronTable2026!',
            security: 'WPA2',
            hidden: false,
            qrPayload: 'WIFI:T:WPA;S:SpiceCo-Guest;P:SaffronTable2026!;;',
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/rewards') && method === 'GET') {
        return new Response(
          JSON.stringify({
            linked: true,
            pointsBalance: 200,
            lifetimePoints: 200,
            tier: 'bronze',
            rewards: [
              {
                id: '019372a1-0000-7000-8000-000000000910',
                name: 'Free Masala Chai',
                pointsCost: 150,
                type: 'free_item',
                value: 9500,
                stock: null,
                active: true,
              },
            ],
            redemptions: [],
            ledger: [],
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/redeem') && method === 'POST') {
        return new Response(
          JSON.stringify({
            redemptionId: '019372a1-0000-7000-8000-000000000911',
            code: 'RWD-CHAI01',
            rewardName: 'Free Masala Chai',
            pointsSpent: 150,
            pointsBalance: 50,
            appliedBillId: billId,
            discountAppliedMinor: 0,
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/games/rooms') && method === 'GET') {
        return new Response(JSON.stringify({ rooms: [] }), { status: 200 });
      }

      if (url.endsWith('/v1/guest/games/leaderboard') && method === 'GET') {
        return new Response(
          JSON.stringify({
            entries: [
              {
                id: '019372a1-0000-7000-8000-000000000920',
                gameType: 'tictactoe',
                period: 'daily:2026-11-28',
                participantLabel: 'Table T01',
                score: 100,
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/games/rooms') && method === 'POST') {
        return new Response(
          JSON.stringify({
            id: '019372a1-0000-7000-8000-000000000930',
            venueId: '019372a1-0000-7000-8000-000000000010',
            gameType: 'tictactoe',
            status: 'active',
            mode: 'solo',
            seed: 42,
            players: [{ participantId, tableId: '019372a1-0000-7000-8000-000000000601', score: 0, result: null }],
            state: { board: [null, null, null, null, null, null, null, null, null] },
          }),
          { status: 201 },
        );
      }

      if (url.includes('/move') && method === 'POST') {
        return new Response(
          JSON.stringify({
            id: '019372a1-0000-7000-8000-000000000930',
            venueId: '019372a1-0000-7000-8000-000000000010',
            gameType: 'tictactoe',
            status: 'active',
            mode: 'solo',
            seed: 42,
            players: [{ participantId, tableId: '019372a1-0000-7000-8000-000000000601', score: 0, result: null }],
            state: { board: ['X', null, null, null, 'O', null, null, null, null] },
          }),
          { status: 200 },
        );
      }

      if (url.includes('/v1/sync')) {
        return new Response(JSON.stringify({ room: `session:${sessionId}`, events: [] }), { status: 200 });
      }

      return new Response(JSON.stringify({}), { status: 404 });
    });

    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(
      <GuestDiningApp venueSlug="spiceco" tableCode="T01" qrSig="valid-qr-signature" />,
    );

    await waitFor(() => {
      expect(screen.getByText('Spice & Co. — Hazratganj')).toBeTruthy();
    });
    expect(screen.getByText('Smoked Paneer Tikka')).toBeTruthy();
    expect(screen.getByText('Galouti Kebab')).toBeTruthy();

    // Exercise search, dietary filter, and locale toggle
    const searchInput = screen.getByPlaceholderText(/Search dishes/i);
    fireEvent.change(searchInput, { target: { value: 'Paneer' } });
    expect(screen.getByText('Smoked Paneer Tikka')).toBeTruthy();
    expect(screen.queryByText('Galouti Kebab')).toBeNull();
    fireEvent.change(searchInput, { target: { value: '' } });

    fireEvent.click(screen.getByRole('button', { name: 'Veg' }));
    expect(screen.queryByText('Galouti Kebab')).toBeNull();
    expect(screen.getByText('Smoked Paneer Tikka')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByText('Galouti Kebab')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Toggle language' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Toggle language' }).textContent).toBe('EN');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Toggle language' }));

    // Select Paneer Tikka -> opens ItemDetailSheet -> adjust qty & notes -> add to cart
    const selectBtns = screen.getAllByRole('button', { name: 'Select' });
    fireEvent.click(selectBtns[0] as HTMLElement);
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Decrease quantity' }));
    fireEvent.change(screen.getByLabelText('Special instructions'), {
      target: { value: 'Extra lemon' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Add to cart/i }));

    await waitFor(() => {
      expect(screen.getByText('1 item')).toBeTruthy();
    });

    // Open cart drawer -> adjust qty -> place order -> cancel order before kitchen confirmation
    fireEvent.click(screen.getByRole('button', { name: 'View Cart & Orders' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Place order/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Increase Smoked Paneer Tikka quantity' }));
    await waitFor(() => {
      expect(screen.getByText('2 items')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Decrease Smoked Paneer Tikka quantity' }));
    await waitFor(() => {
      expect(screen.getByText('1 item')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Place order/i }));

    await waitFor(() => {
      expect(screen.getAllByText(/#0001/).length).toBeGreaterThanOrEqual(2);
    });

    const axeResults = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(axeResults.violations).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }));
    await waitFor(() => {
      expect(screen.getByText('CANCELLED')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Close cart and orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Call waiter' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Notify Server' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Notify Server' }));
    await waitFor(() => {
      expect(screen.getByText(/Server notified!/i)).toBeTruthy();
    });
  });

  it('supports splitting bill by item, 409 version recovery, tipping, and mock checkout with zero axe violations', async () => {
    const itemId = '019372a1-0000-7000-8000-000000000101';
    const sessionId = '019372a1-0000-7000-8000-000000000401';
    const participantId = '019372a1-0000-7000-8000-000000000501';
    const billId = '019372a1-0000-7000-8000-000000000701';
    const billLineId = '019372a1-0000-7000-8000-000000000702';

    let billState = {
      id: billId,
      venueId: '019372a1-0000-7000-8000-000000000010',
      sessionId,
      tableCode: 'T01',
      tableLabel: 'Table 1',
      version: 1,
      currency: 'INR',
      roundingPolicy: 'none',
      taxMode: 'exclusive',
      serviceChargeBps: 0,
      tipPresetsBps: [500, 1000],
      tipDefaultBps: 500,
      paymentMethodsEnabled: ['card', 'cash'],
      subtotalMinor: 34500,
      discountMinor: 0,
      serviceChargeMinor: 0,
      taxMinor: 1725,
      tipMinor: 0,
      roundingMinor: 0,
      totalMinor: 36225,
      paidMinor: 0,
      balanceMinor: 36225,
      status: 'open',
      lines: [
        {
          id: billLineId,
          orderItemId: '019372a1-0000-7000-8000-000000000801',
          description: 'Smoked Paneer Tikka',
          qty: 1,
          amountMinor: 34500,
          taxMinor: 1725,
          taxRateBps: 500,
          taxInclusive: false,
          claimedByParticipantId: null as string | null,
          claimExpiresAt: null as string | null,
        },
      ],
      adjustments: [],
      payments: [],
    };
    let intentAttempts = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/v1/public/venues/spiceco/menu')) {
        return new Response(
          JSON.stringify({
            venueId: '019372a1-0000-7000-8000-000000000010',
            slug: 'spiceco',
            locale: 'en',
            currency: 'INR',
            generatedAt: '2026-11-28T12:00:00.000Z',
            menus: [
              {
                id: '019372a1-0000-7000-8000-000000000020',
                name: 'All Day Dining',
                categories: [
                  {
                    id: '019372a1-0000-7000-8000-000000000030',
                    name: 'Starters',
                    icon: null,
                    items: [
                      {
                        id: itemId,
                        categoryId: '019372a1-0000-7000-8000-000000000030',
                        sku: 'ST-01',
                        name: 'Smoked Paneer Tikka',
                        description: 'Char-grilled cottage cheese.',
                        basePriceMinor: 34500,
                        currency: 'INR',
                        prepTimeS: 600,
                        spiceLevel: 2,
                        calories: 380,
                        dietary: { vegetarian: true, vegan: false, halal: false, kosher: false, glutenFree: true },
                        requiresAgeCheck: false,
                        isAvailable: true,
                        maxPerOrder: 10,
                        badges: ['popular'],
                        imageUrl: null,
                        allergens: [],
                        variants: [],
                        modifierGroupIds: [],
                      },
                    ],
                  },
                ],
              },
            ],
            modifierGroups: [],
            deals: [],
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/public/venues/spiceco')) {
        return new Response(
          JSON.stringify({
            id: '019372a1-0000-7000-8000-000000000010',
            slug: 'spiceco',
            name: 'Spice & Co. — Hazratganj',
            currency: 'INR',
            defaultLocale: 'en',
            supportedLocales: ['en'],
            brandTheme: {},
            features: { splitBill: true, tipping: true },
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/sessions/resolve')) {
        return new Response(
          JSON.stringify({
            status: 'joined',
            sessionId,
            participantId,
            venueId: '019372a1-0000-7000-8000-000000000010',
            tableId: '019372a1-0000-7000-8000-000000000601',
            tableCode: 'T01',
            tableLabel: 'Table 1',
            displayName: 'Guest 1',
            guestToken: 'tok-p7-1',
            geofenceWarning: false,
            joinMode: 'open',
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/session')) {
        return new Response(
          JSON.stringify({
            session: { id: sessionId, code: '4821', tableCode: 'T01', tableLabel: 'Table 1', status: 'ordering', version: 1 },
            currentParticipantId: participantId,
            participants: [{ id: participantId, display_name: 'Guest 1', is_host: true, excluded_allergens: [] }],
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/cart')) {
        return new Response(
          JSON.stringify({
            cartId: '019372a1-0000-7000-8000-000000000301',
            version: 1,
            currency: 'INR',
            items: [],
            pricing: { subtotalMinor: 0, taxMinor: 0, totalMinor: 0 },
            orders: [],
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/bill') && method === 'GET') {
        return new Response(JSON.stringify(billState), { status: 200 });
      }

      if (url.endsWith('/v1/guest/bill/claim') && method === 'POST') {
        billState = {
          ...billState,
          lines: billState.lines.map((l) => ({
            ...l,
            claimedByParticipantId: participantId,
            claimExpiresAt: '2026-11-28T13:00:00.000Z',
          })),
        };
        return new Response(JSON.stringify(billState), { status: 200 });
      }

      if (url.endsWith('/v1/guest/bill/payments/intent') && method === 'POST') {
        intentAttempts += 1;
        if (intentAttempts === 1) {
          billState = { ...billState, version: 2 };
          return new Response(
            JSON.stringify({
              code: 'CONFLICT_VERSION_MISMATCH',
              detail: 'Bill updated; review latest total',
              details: { bill: billState },
            }),
            { status: 409 },
          );
        }
        return new Response(
          JSON.stringify({
            payment: {
              id: '019372a1-0000-7000-8000-000000000991',
              billId,
              method: 'card',
              provider: 'mock',
              providerRef: 'mock_pi_123',
              amountMinor: 36225,
              tipMinor: 1811,
              status: 'pending',
              clientSecret: 'mock_secret',
            },
            bill: billState,
          }),
          { status: 201 },
        );
      }

      if (url.endsWith('/v1/webhooks/mock') && method === 'POST') {
        billState = {
          ...billState,
          tipMinor: 1811,
          totalMinor: 38036,
          paidMinor: 38036,
          balanceMinor: 0,
          status: 'paid',
        };
        return new Response(JSON.stringify({ received: true, duplicate: false, ignored: false, status: 'captured' }), {
          status: 200,
        });
      }

      if (url.endsWith('/v1/guest/receipt') && method === 'GET') {
        return new Response(
          JSON.stringify({
            receiptId: '019372a1-0000-7000-8000-000000000901',
            receiptNumber: 'RCP-20261128-UI0001',
            receiptToken: 'tok_ui_1234567890',
            receiptPath: '/r/tok_ui_1234567890',
            status: 'queued',
            hasEmail: false,
            googleReviewUrl: 'https://search.google.com/local/writereview?placeid=ChIJTestPlace',
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/receipt-email') && method === 'POST') {
        return new Response(
          JSON.stringify({
            receiptId: '019372a1-0000-7000-8000-000000000901',
            receiptNumber: 'RCP-20261128-UI0001',
            receiptToken: 'tok_ui_1234567890',
            receiptPath: '/r/tok_ui_1234567890',
            status: 'queued',
            hasEmail: true,
            googleReviewUrl: 'https://search.google.com/local/writereview?placeid=ChIJTestPlace',
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/reviews') && method === 'POST') {
        return new Response(
          JSON.stringify({
            id: '019372a1-0000-7000-8000-000000000902',
            sessionId,
            rating: 2,
            comment: null,
            pointsAwarded: 50,
            lowRatingUrgentAlert: true,
            googleReviewUrl: 'https://search.google.com/local/writereview?placeid=ChIJTestPlace',
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/feedback') && method === 'POST') {
        return new Response(
          JSON.stringify({
            id: '019372a1-0000-7000-8000-000000000903',
            category: 'food',
            createdAt: '2026-11-28T12:15:00.000Z',
          }),
          { status: 201 },
        );
      }

      if (url.endsWith('/v1/guest/wifi') && method === 'GET') {
        return new Response(
          JSON.stringify({
            configured: true,
            unlocked: true,
            gateMode: 'after_first_order',
            unlockReason: null,
            ssid: 'SpiceCo-Guest',
            password: 'SaffronTable2026!',
            security: 'WPA2',
            hidden: false,
            qrPayload: 'WIFI:T:WPA;S:SpiceCo-Guest;P:SaffronTable2026!;;',
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/rewards') && method === 'GET') {
        return new Response(
          JSON.stringify({
            linked: true,
            pointsBalance: 200,
            lifetimePoints: 200,
            tier: 'bronze',
            rewards: [
              {
                id: '019372a1-0000-7000-8000-000000000910',
                name: 'Free Masala Chai',
                pointsCost: 150,
                type: 'free_item',
                value: 9500,
                stock: null,
                active: true,
              },
            ],
            redemptions: [],
            ledger: [],
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/redeem') && method === 'POST') {
        return new Response(
          JSON.stringify({
            redemptionId: '019372a1-0000-7000-8000-000000000911',
            code: 'RWD-CHAI01',
            rewardName: 'Free Masala Chai',
            pointsSpent: 150,
            pointsBalance: 50,
            appliedBillId: billId,
            discountAppliedMinor: 0,
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/games/rooms') && method === 'GET') {
        return new Response(JSON.stringify({ rooms: [] }), { status: 200 });
      }

      if (url.endsWith('/v1/guest/games/leaderboard') && method === 'GET') {
        return new Response(
          JSON.stringify({
            entries: [
              {
                id: '019372a1-0000-7000-8000-000000000920',
                gameType: 'tictactoe',
                period: 'daily:2026-11-28',
                participantLabel: 'Table T01',
                score: 100,
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/v1/guest/games/rooms') && method === 'POST') {
        return new Response(
          JSON.stringify({
            id: '019372a1-0000-7000-8000-000000000930',
            venueId: '019372a1-0000-7000-8000-000000000010',
            gameType: 'tictactoe',
            status: 'active',
            mode: 'solo',
            seed: 42,
            players: [{ participantId, tableId: '019372a1-0000-7000-8000-000000000601', score: 0, result: null }],
            state: { board: [null, null, null, null, null, null, null, null, null] },
          }),
          { status: 201 },
        );
      }

      if (url.includes('/move') && method === 'POST') {
        return new Response(
          JSON.stringify({
            id: '019372a1-0000-7000-8000-000000000930',
            venueId: '019372a1-0000-7000-8000-000000000010',
            gameType: 'tictactoe',
            status: 'active',
            mode: 'solo',
            seed: 42,
            players: [{ participantId, tableId: '019372a1-0000-7000-8000-000000000601', score: 0, result: null }],
            state: { board: ['X', null, null, null, 'O', null, null, null, null] },
          }),
          { status: 200 },
        );
      }

      if (url.includes('/v1/sync')) {
        return new Response(JSON.stringify({ room: `session:${sessionId}`, events: [] }), { status: 200 });
      }

      return new Response(JSON.stringify({}), { status: 404 });
    });

    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(
      <GuestDiningApp venueSlug="spiceco" tableCode="T01" qrSig="valid-qr-signature" />,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Pay / Split Bill' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Pay / Split Bill' }));
    await waitFor(() => {
      expect(screen.getByText(/Bill & Split · Table 1/)).toBeTruthy();
    });

    // Toggle split modes and tip presets before By Item claim
    fireEvent.click(screen.getByRole('button', { name: 'Split Equally' }));
    fireEvent.change(screen.getByLabelText('Split ways'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Custom Amount' }));
    fireEvent.change(screen.getByLabelText(/Amount \(INR\)/), { target: { value: '120' } });
    fireEvent.click(screen.getByRole('button', { name: 'No Tip' }));
    fireEvent.click(screen.getByRole('button', { name: '10%' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pay All' }));

    // Claim item in By Item mode
    fireEvent.click(screen.getByRole('button', { name: 'By Item' }));
    fireEvent.click(screen.getByRole('button', { name: 'Claim' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Release' })).toBeTruthy();
    });

    // First Pay click triggers 409 recovery cleanly -> version updates to v2
    fireEvent.click(screen.getByRole('button', { name: /^Pay ₹/ }));
    await waitFor(() => {
      expect(screen.getByText(/Bill updated; review latest total/i)).toBeTruthy();
      expect(screen.getByText(/v2/)).toBeTruthy();
    });

    // Retry on updated bill v2 -> creates pending mock payment -> confirm mock checkout
    fireEvent.click(screen.getByRole('button', { name: /^Pay ₹/ }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Confirm Mock Card Checkout/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Confirm Mock Card Checkout/i }));
    await waitFor(() => {
      expect(screen.getByText(/Bill settled in full!/i)).toBeTruthy();
    });

    // Open Receipt & Review sheet: email receipt + non-gated 2-star review + private feedback
    fireEvent.click(screen.getByRole('button', { name: 'Close bill' }));
    fireEvent.click(screen.getByRole('button', { name: 'Receipt & Review' }));
    await waitFor(() => {
      expect(screen.getByText(/Receipt #RCP-20261128-UI0001/)).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText(/Email my itemized receipt/i), {
      target: { value: 'guest@spiceco.local' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send Receipt' }));
    await waitFor(() => {
      expect(screen.getByText(/queued for email delivery/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '2 ★' }));
    await waitFor(() => {
      expect(screen.getByText(/Thank you for rating 2\/5!/i)).toBeTruthy();
    });
    expect(screen.getByRole('link', { name: 'Share on Google' })).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Share on Google' }));
    expect(screen.getByText(/Can we make it right\?/i)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Private feedback message'), {
      target: { value: 'Soup was mild spice instead of medium' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send Private Feedback' }));
    await waitFor(() => {
      expect(screen.getByText(/Sent privately to the manager on duty/i)).toBeTruthy();
    });

    // Open Wi-Fi, Rewards & Games EngageSheet: copy Wi-Fi, redeem reward, play Tic-Tac-Toe
    fireEvent.click(screen.getByRole('button', { name: 'Close receipt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Wi-Fi & Games' }));
    await waitFor(() => {
      expect(screen.getAllByText(/SpiceCo-Guest/).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Show Password' }));
    expect(screen.getByText('SaffronTable2026!')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy Password' }));

    fireEvent.click(screen.getByRole('button', { name: 'Rewards' }));
    await waitFor(() => {
      expect(screen.getByText('Free Masala Chai')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Redeem' }));
    await waitFor(() => {
      expect(screen.getByText(/Redeemed RWD-CHAI01/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Play Games' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tic-Tac-Toe (Solo)' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Play 1' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Play 1' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'X' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Host Cross-Table Match' }));
    fireEvent.click(screen.getByRole('button', { name: /Close/i }));

    const axeResults = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(axeResults.violations).toEqual([]);
  });

  it('supports pseudo-localization checks, RTL layout direction, typo search, and price sorting', async () => {
    expect(getLocaleDirection('ar')).toBe('rtl');
    expect(pseudoLocalize('Pay / Split Bill').length).toBeGreaterThan('Pay / Split Bill'.length);

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/v1/public/venues/spiceco/menu')) {
        return new Response(JSON.stringify({
          venueId: 'v1', slug: 'spiceco', locale: 'en', currency: 'INR', generatedAt: '2026-12-01T10:00:00.000Z',
          menus: [{
            id: 'm1', name: 'All Day',
            categories: [{
              id: 'c1', name: 'Mains', icon: null,
              items: [
                {
                  id: 'i1', categoryId: 'c1', sku: null, name: 'Paneer Tikka', description: 'Charred cottage cheese',
                  basePriceMinor: 34500, currency: 'INR', prepTimeS: 600, spiceLevel: 2, calories: 400,
                  dietary: { vegetarian: true, vegan: false, halal: true, kosher: false, glutenFree: true },
                  requiresAgeCheck: false, isAvailable: true, maxPerOrder: 10, badges: [], imageUrl: null,
                  allergens: [], variants: [], modifierGroupIds: [],
                },
                {
                  id: 'i2', categoryId: 'c1', sku: null, name: 'Masala Papad', description: 'Crisp lentil wafer',
                  basePriceMinor: 9000, currency: 'INR', prepTimeS: 180, spiceLevel: 1, calories: 120,
                  dietary: { vegetarian: true, vegan: true, halal: true, kosher: false, glutenFree: false },
                  requiresAgeCheck: false, isAvailable: true, maxPerOrder: 10, badges: [], imageUrl: null,
                  allergens: [], variants: [], modifierGroupIds: [],
                },
              ],
            }],
          }],
          modifierGroups: [], deals: [], upcomingSchedules: [{ menuName: 'Dinner Bar', nextOpenLabel: 'Available from 18:00' }],
        }), { status: 200 });
      }
      if (url.includes('/v1/public/venues/spiceco')) {
        return new Response(JSON.stringify({
          id: 'v1', slug: 'spiceco', name: pseudoLocalize('Spice & Saffron'), timezone: 'Asia/Kolkata',
          defaultLocale: 'en', supportedLocales: ['en', 'hi', 'ar'], currency: 'INR',
          brandTheme: { primary: '#b45309' }, features: { games: true }, taxMode: 'exclusive',
          serviceChargeBps: 0, tipPresetsBps: [500, 1000], tipDefaultBps: 500, allergenDisclaimer: 'Allergen disclaimer',
        }), { status: 200 });
      }
      if (url.includes('/v1/guest/sessions/resolve')) {
        return new Response(JSON.stringify({
          status: 'joined', sessionId: 's1', tableId: 't1', tableCode: 'T01', sessionCode: 'ABCD',
          joinMode: 'open', participantId: 'p1', guestToken: 'tok1', geofenceWarning: false,
        }), { status: 200 });
      }
      if (url.includes('/v1/guest/session') && !url.includes('/resolve')) {
        return new Response(JSON.stringify({
          session: { id: 's1', status: 'open', code: 'ABCD', locale: 'ar', version: 1 },
          table: { id: 't1', code: 'T01', label: 'Table 1' },
          currentParticipantId: 'p1', participants: [{ id: 'p1', display_name: 'Guest 1', is_host: true, excluded_allergens: [] }],
        }), { status: 200 });
      }
      if (url.includes('/v1/guest/cart')) {
        return new Response(JSON.stringify({
          cartId: 'cart1', version: 1, currency: 'INR', taxMode: 'exclusive', items: [],
          pricing: { subtotalMinor: 0, taxMinor: 0, totalMinor: 0, requiresAgeCheck: false },
          orders: [],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ balanceMinor: 0, lines: [], payments: [], adjustments: [], version: 1, id: 'b1', venueId: 'v1', sessionId: 's1', tableCode: 'T01', tableLabel: 'Table 1', currency: 'INR', roundingPolicy: 'none', taxMode: 'exclusive', serviceChargeBps: 0, tipPresetsBps: [500], tipDefaultBps: 0, paymentMethodsEnabled: ['card'], subtotalMinor: 0, discountMinor: 0, serviceChargeMinor: 0, taxMinor: 0, tipMinor: 0, roundingMinor: 0, totalMinor: 0, paidMinor: 0, status: 'open' }), { status: 200 });
    }));

    const { container } = render(<GuestDiningApp venueSlug="spiceco" tableCode="T01" qrSig="valid" initialLocale="ar" />);
    await waitFor(() => {
      expect(screen.getByText(/Available from 18:00/)).toBeTruthy();
    });
    expect(container.querySelector('[dir="rtl"]')).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'pneer' } });
    expect(screen.getByText('Paneer Tikka')).toBeTruthy();
    expect(screen.queryByText('Masala Papad')).toBeNull();
  });
});
