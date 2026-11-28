import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
            qty: 1,
            unitPriceMinor: 34500,
            lineTotalMinor: 34500,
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

    // Filter to Vegetarian only
    fireEvent.click(screen.getByRole('button', { name: 'Veg' }));
    expect(screen.queryByText('Galouti Kebab')).toBeNull();
    expect(screen.getByText('Smoked Paneer Tikka')).toBeTruthy();

    // Select Paneer Tikka -> opens ItemDetailSheet -> add to cart
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Add to cart/i }));

    await waitFor(() => {
      expect(screen.getByText('1 item')).toBeTruthy();
    });

    // Open cart drawer -> place order -> cancel order before kitchen confirmation
    fireEvent.click(screen.getByRole('button', { name: 'View Cart & Orders' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Place order/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Place order/i }));

    await waitFor(() => {
      expect(screen.getByText(/#0001/)).toBeTruthy();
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
});
