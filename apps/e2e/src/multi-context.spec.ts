import { expect, test } from '@playwright/test';
import type pg from 'pg';
import {
  addDishToCart,
  API_URL,
  apiLogin,
  CONSOLE_URL,
  createAdminPool,
  fetchTableQrUrls,
  percentile,
  resetDemoActiveState,
  signInConsolePage,
} from './helpers.js';

const STAFF_PASS = 'TableFlowDevPass123!';

async function placeQuickApiOrderForLatency(
  qrUrl: string,
  firstItemId: string,
  tableLabelCode: string,
): Promise<void> {
  const u = new URL(qrUrl);
  const k = u.searchParams.get('k') ?? '';
  const resolveRes = await fetch(`${API_URL}/v1/guest/sessions/resolve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ venueSlug: 'spiceco', tableCode: tableLabelCode, k }),
  });
  expect(resolveRes.ok).toBe(true);
  const resolved = (await resolveRes.json()) as { guestToken?: string };
  const token = resolved.guestToken;
  if (token === undefined) {
    throw new Error(`Missing guestToken for ${tableLabelCode}`);
  }

  const cartRes = await fetch(`${API_URL}/v1/guest/cart/items`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ itemId: firstItemId, qty: 1 }),
  });
  expect(cartRes.ok).toBe(true);

  const ordRes = await fetch(`${API_URL}/v1/guest/orders`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': `e2e-lat-${tableLabelCode}-${Date.now()}`,
    },
    body: JSON.stringify({ ageConfirmed: true }),
  });
  expect(ordRes.ok).toBe(true);
}

test.describe('Step 4 Multi-Context Real-Time E2E (Guest A, Guest B, Waiter, Kitchen)', () => {
  let pool: pg.Pool;
  let qrUrls: Record<string, string>;
  let firstStarterItemId: string;

  test.beforeAll(async () => {
    pool = createAdminPool();
    await resetDemoActiveState(pool);
    const owner = await apiLogin('owner@spiceco.local', STAFF_PASS);
    qrUrls = await fetchTableQrUrls(owner.accessToken);

    const menuRes = await fetch(`${API_URL}/v1/public/venues/spiceco/menu?lang=en`);
    const menuData = (await menuRes.json()) as {
      menus: Array<{ categories: Array<{ items: Array<{ id: string }> }> }>;
    };
    const id = menuData.menus[0]?.categories[0]?.items[0]?.id;
    if (id === undefined) {
      throw new Error('Failed to load seed starter item id');
    }
    firstStarterItemId = id;
  });

  test.afterAll(async () => {
    await resetDemoActiveState(pool);
    await pool.end();
  });

  test('executes full 4-context restaurant lifecycle scenarios (a)-(f) and verifies confirm->KDS p95 < 500ms', async ({
    browser,
  }) => {
    const guestACtx = await browser.newContext();
    const guestBCtx = await browser.newContext();
    const waiterCtx = await browser.newContext();
    const kitchenCtx = await browser.newContext();

    const guestA = await guestACtx.newPage();
    const guestB = await guestBCtx.newPage();
    const waiter = await waiterCtx.newPage();
    const kitchen = await kitchenCtx.newPage();

    try {
      await signInConsolePage(waiter, `${CONSOLE_URL}/orders`, 'waiter1@spiceco.local', STAFF_PASS);
      await signInConsolePage(kitchen, `${CONSOLE_URL}/kds`, 'manager@spiceco.local', STAFF_PASS);

      // Ensure kitchen & waiter WebSockets finish initial join/sync cleanly
      await expect(waiter.getByRole('heading', { name: 'Live Orders Queue' })).toBeVisible();
      await expect(kitchen.getByRole('region', { name: 'Kitchen Display System' })).toBeVisible();

      // -----------------------------------------------------------------------
      // Scenario (a): scan -> shared cart -> order -> confirm -> KDS -> bump -> Served
      // -----------------------------------------------------------------------
      const t01Url = qrUrls['T01'];
      const t02Url = qrUrls['T02'];
      const t03Url = qrUrls['T03'];
      if (t01Url === undefined || t02Url === undefined || t03Url === undefined) {
        throw new Error('Missing seeded QR URLs for T01..T03');
      }

      await guestA.goto(t01Url);
      await expect(guestA.getByText('Smoked Paneer Tikka')).toBeVisible();

      await guestB.goto(t01Url);
      await expect(guestB.getByText('Crispy Honey Chilli Lotus Stem')).toBeVisible();

      // Verify both guests joined the exact same Table T01 session code
      const codeA = await guestA.getByText(/Code: [A-Z0-9]{4}/).textContent();
      const codeB = await guestB.getByText(/Code: [A-Z0-9]{4}/).textContent();
      expect(codeA).toBeTruthy();
      expect(codeA).toBe(codeB);

      // Shared cart: Guest A adds Paneer Tikka, Guest B adds Lotus Stem
      await addDishToCart(guestA, 'Smoked Paneer Tikka');
      await addDishToCart(guestB, 'Crispy Honey Chilli Lotus Stem');
      await expect(guestA.getByText('2 items')).toBeVisible();
      await expect(guestB.getByText('2 items')).toBeVisible();

      // Place order from Guest A
      await guestA.getByRole('button', { name: 'View Cart & Orders' }).click();
      await guestA.getByRole('button', { name: /Place order/i }).click();
      await expect(guestA.getByText('Order sent to staff!')).toBeVisible();

      // Also enqueue 4 quick latency orders on T04..T07 so we measure p95 across 5 confirms
      for (const code of ['T04', 'T05', 'T06', 'T07'] as const) {
        const u = qrUrls[code];
        if (u === undefined) {
          throw new Error(`Missing QR URL for ${code}`);
        }
        await placeQuickApiOrderForLatency(u, firstStarterItemId, code);
      }

      // Let waiter inbox finish rendering T07 before starting timing loop
      await expect(waiter.locator('article', { hasText: '(T07)' }).first()).toBeVisible();

      const samplesMs: number[] = [];
      for (const code of ['T01', 'T04', 'T05', 'T06', 'T07'] as const) {
        const orderCard = waiter.locator('article', { hasText: `(${code})` }).first();
        await expect(orderCard).toBeVisible();
        const confirmBtn = orderCard.getByRole('button', { name: /Confirm & Fire/i });
        await expect(confirmBtn).toBeVisible();

        const kdsCard = kitchen.locator('article', { hasText: code }).first();
        const t0 = performance.now();
        await confirmBtn.click();
        await expect(kdsCard).toBeVisible();
        samplesMs.push(Math.round(performance.now() - t0));
      }

      const sorted = [...samplesMs].sort((a, b) => a - b);
      const p50 = percentile(sorted, 50);
      const p95 = percentile(sorted, 95);
      console.log(
        `CONFIRM_TO_KDS_LATENCY_MS samples=${JSON.stringify(samplesMs)} p50=${p50} p95=${p95}`,
      );
      expect(p95).toBeLessThan(500);

      // Kitchen bumps T01 items Ready -> Serve -> both guests see "Served"
      const t01Ticket = kitchen.locator('article', { hasText: 'T01' }).first();
      await t01Ticket.getByRole('button', { name: 'Bump Smoked Paneer Tikka' }).click();
      await t01Ticket.getByRole('button', { name: 'Bump Crispy Honey Chilli Lotus Stem' }).click();
      await t01Ticket.getByRole('button', { name: 'Serve Smoked Paneer Tikka' }).click();
      await t01Ticket.getByRole('button', { name: 'Serve Crispy Honey Chilli Lotus Stem' }).click();

      await expect(guestA.getByRole('dialog').getByText('Served')).toBeVisible();
      await guestA.getByRole('button', { name: 'Close cart and orders' }).click();

      await guestB.getByRole('button', { name: 'View Cart & Orders' }).click();
      await expect(guestB.getByRole('dialog').getByText('Served')).toBeVisible();
      await guestB.getByRole('button', { name: 'Close cart and orders' }).click();

      // -----------------------------------------------------------------------
      // Scenario (c): call waiter -> floor map pulse -> acknowledge -> "on the way"
      // -----------------------------------------------------------------------
      await waiter.getByRole('button', { name: 'Floor' }).click();
      await expect(waiter.getByRole('region', { name: 'Floor editor and QR manager' })).toBeVisible();

      await guestA.getByRole('button', { name: 'Call waiter' }).click();
      await guestA.getByRole('button', { name: 'Water Refill' }).click();
      const pulseStart = performance.now();
      await guestA.getByRole('button', { name: 'Notify Server' }).click();

      const pulsingTable = waiter.locator('g[data-table-code="T01"][data-pulse="true"]');
      await expect(pulsingTable).toBeVisible();
      const pulseLatencyMs = Math.round(performance.now() - pulseStart);
      console.log(`CALL_WAITER_PULSE_LATENCY_MS=${pulseLatencyMs}`);
      expect(pulseLatencyMs).toBeLessThan(1000);

      await expect(guestA.getByText(/Server notified!/i)).toBeVisible();
      await guestA.getByRole('button', { name: 'Close assistance sheet' }).click();
      await expect(waiter.getByText('T01 · WATER')).toBeVisible();

      await waiter.getByRole('button', { name: 'Acknowledge' }).first().click();
      await expect(
        guestA.getByText('Your server acknowledged your request and is on the way.'),
      ).toBeVisible();

      // Switch waiter back to Orders for scenario (b)
      await waiter.getByRole('button', { name: 'Orders' }).click();

      // -----------------------------------------------------------------------
      // Scenario (b): item rejected -> guest notified with alternatives
      // -----------------------------------------------------------------------
      const guestT02 = await guestACtx.newPage();
      await guestT02.goto(t02Url);
      await expect(guestT02.getByText('Lucknowi Galouti Kebab')).toBeVisible();
      await addDishToCart(guestT02, 'Lucknowi Galouti Kebab');
      await guestT02.getByRole('button', { name: 'View Cart & Orders' }).click();
      await guestT02.getByRole('button', { name: /Place order/i }).click();

      const t02OrderCard = waiter.locator('article', { hasText: '(T02)' }).first();
      await expect(t02OrderCard).toBeVisible();
      await t02OrderCard.locator('input[placeholder*="Rejection"]').fill('Tandoor oven cooling');
      await t02OrderCard.getByRole('button', { name: 'Reject Order' }).click();

      await expect(guestT02.getByText('REJECTED', { exact: true })).toBeVisible();
      await expect(guestT02.getByText('Reason: Tandoor oven cooling')).toBeVisible();
      const altRegion = guestT02.getByRole('region', { name: /Suggested alternatives/i });
      await expect(altRegion).toBeVisible();
      await altRegion.getByRole('button', { name: /Try /i }).first().click();
      await expect(guestT02.getByRole('dialog').getByRole('button', { name: /Add to cart/i })).toBeVisible();
      await guestT02.close();

      // -----------------------------------------------------------------------
      // Scenario (d): split bill by item A & B, different tips, mock pay, receipt queued, session closes at 0
      // -----------------------------------------------------------------------
      await guestA.getByRole('button', { name: 'Pay / Split Bill' }).click();
      await guestB.getByRole('button', { name: 'Pay / Split Bill' }).click();

      const billDialogA = guestA.getByRole('dialog');
      const billDialogB = guestB.getByRole('dialog');

      await billDialogA.getByRole('button', { name: 'By Item' }).click();
      await billDialogB.getByRole('button', { name: 'By Item' }).click();

      await billDialogA.getByRole('button', { name: 'Claim', exact: true }).first().click();
      await expect(billDialogA.getByText('Claimed by you')).toBeVisible();

      // Wait for Socket.IO sync to show Claimed on B for A's item, then B claims remaining item
      await expect(billDialogB.getByRole('button', { name: 'Claimed', exact: true })).toBeVisible();
      await billDialogB.getByRole('button', { name: 'Claim', exact: true }).first().click();
      await expect(billDialogB.getByText('Claimed by you')).toBeVisible();

      // Different tips: A selects 10%, B selects 15%
      await billDialogA.getByRole('button', { name: '10%', exact: true }).click();
      await billDialogB.getByRole('button', { name: '15%', exact: true }).click();

      await billDialogA.getByRole('button', { name: /^Pay ₹/ }).click();
      await billDialogA.getByRole('button', { name: /Confirm Mock Card Checkout/i }).click();
      await expect(billDialogA.getByText(/PARTIALLY PAID/i)).toBeVisible();

      await billDialogB.getByRole('button', { name: /^Pay ₹/ }).click();
      await billDialogB.getByRole('button', { name: /Confirm Mock Card Checkout/i }).click();
      await expect(
        billDialogB.getByText('Bill settled in full! Thank you for dining with us.'),
      ).toBeVisible();
      await expect(
        billDialogA.getByText('Bill settled in full! Thank you for dining with us.'),
      ).toBeVisible();

      await billDialogA.getByRole('button', { name: 'Close bill' }).click();
      await guestA.getByRole('button', { name: 'Receipt & Review' }).click();
      await guestA.getByLabel('Email my itemized receipt (+ PDF)').fill('diner-a@example.com');
      await guestA.getByRole('button', { name: 'Send Receipt' }).click();
      await expect(guestA.getByText(/queued for email delivery/i)).toBeVisible();

      // Verify persisted session close + balance 0 + receipt queued in PG
      const sessCheck = await pool.query<{
        sess_status: string;
        balance_minor: string;
        receipt_status: string;
      }>(
        `SELECT s.status AS sess_status, b.balance_minor::text, r.status AS receipt_status
         FROM table_sessions s
         JOIN tables t ON t.id = s.table_id
         JOIN bills b ON b.session_id = s.id
         JOIN receipts r ON r.session_id = s.id
         WHERE t.code = 'T01'
         ORDER BY s.created_at DESC LIMIT 1`,
      );
      expect(sessCheck.rows[0]?.sess_status).toBe('closed');
      expect(sessCheck.rows[0]?.balance_minor).toBe('0');
      expect(sessCheck.rows[0]?.receipt_status).toBe('queued');

      // -----------------------------------------------------------------------
      // Scenario (e): payment failure -> retry with another method, claims preserved
      // Scenario (f): stale bill version -> 409 -> UI recovers without losing selection
      // -----------------------------------------------------------------------
      const guestT03 = await guestACtx.newPage();
      await guestT03.goto(t03Url);
      await expect(guestT03.getByText('Smoked Paneer Tikka')).toBeVisible();
      await addDishToCart(guestT03, 'Smoked Paneer Tikka');
      await addDishToCart(guestT03, 'Dahi Puri Chaat');

      await guestT03.getByRole('button', { name: 'View Cart & Orders' }).click();
      await guestT03.getByRole('button', { name: /Place order/i }).click();
      await expect(guestT03.getByText('Order sent to staff!')).toBeVisible();
      await guestT03.getByRole('button', { name: 'Close cart and orders' }).click();

      const t03OrderCard = waiter.locator('article', { hasText: '(T03)' }).first();
      await expect(t03OrderCard).toBeVisible();
      await t03OrderCard.getByRole('button', { name: /Confirm & Fire/i }).click();

      await guestT03.getByRole('button', { name: 'Pay / Split Bill' }).click();
      const billDialogT03 = guestT03.getByRole('dialog');
      await billDialogT03.getByRole('button', { name: 'By Item' }).click();
      await billDialogT03.getByRole('button', { name: 'Claim', exact: true }).first().click();
      await expect(billDialogT03.getByText('Claimed by you')).toBeVisible();

      const intentResPromise = guestT03.waitForResponse(
        (res) => res.url().includes('/v1/guest/bill/payments/intent') && res.status() === 201,
      );
      await billDialogT03.getByRole('button', { name: /^Pay ₹/ }).click();
      const intentRes = await intentResPromise;
      const intentPayload = (await intentRes.json()) as {
        payment: { providerRef: string | null };
      };
      const failedProviderRef = intentPayload.payment.providerRef;
      expect(failedProviderRef).toBeTruthy();

      // Deliver signed/mock payment.failed webhook
      const failWebhook = await fetch(`${API_URL}/v1/webhooks/mock`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          eventId: `evt_fail_${Date.now()}`,
          type: 'payment.failed',
          providerRef: failedProviderRef,
          status: 'failed',
          failureCode: 'card_declined',
        }),
      });
      expect(failWebhook.ok).toBe(true);

      await expect(
        billDialogT03.getByText(
          'Payment failed — your claimed items are preserved. Choose another method and retry.',
        ),
      ).toBeVisible();
      await expect(billDialogT03.getByText('Claimed by you')).toBeVisible();

      // Retry with UPI / QR while claim is preserved
      await billDialogT03.getByRole('button', { name: 'UPI / QR', exact: true }).click();
      await billDialogT03.getByRole('button', { name: /^Pay ₹/ }).click();
      await billDialogT03.getByRole('button', { name: /Confirm Mock UPI \/ QR Checkout/i }).click();
      await expect(billDialogT03.getByText(/PARTIALLY PAID/i)).toBeVisible();

      // Scenario (f): claim second item, hold stale bill version while manager applies ₹1 discount
      await billDialogT03.getByRole('button', { name: 'Claim', exact: true }).first().click();
      await expect(billDialogT03.getByRole('button', { name: 'Release', exact: true })).toHaveCount(1);
      await billDialogT03.getByRole('button', { name: '10%', exact: true }).click();

      const staleVersionBadge = await billDialogT03.getByText(/· v\d+/).textContent();
      await guestT03.route('**/v1/guest/bill', (route) => route.abort());

      // Manager applies ₹1 discount on Table 3 bill via Cashier Console UI
      await kitchen.getByRole('button', { name: 'Cashier' }).click();
      const t3BillBtn = kitchen.getByRole('button', { name: /Table 3/ }).first();
      await expect(t3BillBtn).toBeVisible();
      await t3BillBtn.click();
      await kitchen.locator('#cashier-adj-amount').fill('1');
      const adjPromise = kitchen.waitForResponse(
        (res) => res.url().includes('/adjust') && res.status() === 200,
      );
      await kitchen.getByRole('button', { name: 'Apply Adjustment' }).click();
      await adjPromise;

      const conflictResPromise = guestT03.waitForResponse(
        (res) => res.url().includes('/v1/guest/bill/payments/intent') && res.status() === 409,
      );
      await billDialogT03.getByRole('button', { name: /^Pay ₹/ }).click();
      await conflictResPromise;
      await guestT03.unroute('**/v1/guest/bill');

      await expect(
        billDialogT03.getByText(/Bill updated since you loaded it/i),
      ).toBeVisible();
      const updatedVersionBadge = await billDialogT03.getByText(/· v\d+/).textContent();
      expect(updatedVersionBadge).not.toBe(staleVersionBadge);
      // Verify selection (Release / Claimed) was NOT lost on 409 recovery
      await expect(billDialogT03.getByRole('button', { name: 'Release', exact: true })).toHaveCount(1);

      // Retry with fresh recovered bill version and settle T03 cleanly
      await billDialogT03.getByRole('button', { name: /^Pay ₹/ }).click();
      await billDialogT03.getByRole('button', { name: /Confirm Mock UPI \/ QR Checkout/i }).click();
      await expect(
        billDialogT03.getByText('Bill settled in full! Thank you for dining with us.'),
      ).toBeVisible();
      await guestT03.close();
    } finally {
      await guestACtx.close();
      await guestBCtx.close();
      await waiterCtx.close();
      await kitchenCtx.close();
    }
  });
});
