import { expect, test } from '@playwright/test';
import {
  API_URL,
  CONSOLE_URL,
  GUEST_URL,
  apiLogin,
  createAdminPool,
  fetchTableQrUrls,
  resetDemoActiveState,
  signInConsolePage,
} from './helpers.js';

const adminPool = createAdminPool();

test.afterAll(async () => {
  await resetDemoActiveState(adminPool);
  await adminPool.end();
});

test.describe('HTTP Security Headers, Stored XSS Rendering & SSR Cache Staleness', () => {
  test('verifies security headers on Guest, Console, and API plus SSR cache bust <= 3s and stored XSS safety', async ({
    browser,
  }) => {
    await resetDemoActiveState(adminPool);

    const ownerAuth = await apiLogin('owner@spiceco.local', 'TableFlowDevPass123!');
    const qrUrls = await fetchTableQrUrls(ownerAuth.accessToken);
    const t01Url = qrUrls['T01'];
    if (t01Url === undefined) {
      throw new Error('Missing seeded QR URL for T01');
    }
    const parsedQr = new URL(t01Url);
    const k = parsedQr.searchParams.get('k') ?? '';

    // 1. Check real HTTP security headers across API, Guest (Next.js production), and Console (Vite preview)
    const [apiHdrRes, guestHdrRes, consoleHdrRes] = await Promise.all([
      fetch(`${API_URL}/readyz`),
      fetch(`${GUEST_URL}/t/T01?k=${encodeURIComponent(k)}`),
      fetch(`${CONSOLE_URL}/`),
    ]);
    expect(apiHdrRes.status).toBe(200);
    expect(guestHdrRes.status).toBe(200);
    expect(consoleHdrRes.status).toBe(200);

    for (const [label, h] of [
      ['api', apiHdrRes.headers],
      ['guest', guestHdrRes.headers],
      ['console', consoleHdrRes.headers],
    ] as const) {
      expect(h.get('x-content-type-options'), `${label} nosniff`).toBe('nosniff');
      expect(h.get('referrer-policy'), `${label} referrer-policy`).toBeTruthy();
      expect(h.get('permissions-policy'), `${label} permissions-policy`).toBeTruthy();
      expect(h.get('x-frame-options'), `${label} x-frame-options`).toBe('DENY');
    }

    const guestCsp = guestHdrRes.headers.get('content-security-policy') ?? '';
    expect(guestCsp).toContain('nonce-');
    expect(guestCsp).toContain("frame-ancestors 'none'");
    expect(guestHdrRes.headers.get('strict-transport-security')).toContain('max-age=31536000');

    const consoleCsp = consoleHdrRes.headers.get('content-security-policy') ?? '';
    expect(consoleCsp).toContain('nonce-');
    expect(consoleCsp).toContain("frame-ancestors 'none'");

    // 2. Stored-XSS safety across Guest -> Submit Order -> Console Inbox / KDS
    const guestCtx = await browser.newContext();
    const consoleCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    const consolePage = await consoleCtx.newPage();

    let sawDialog = false;
    const onDialog = () => {
      sawDialog = true;
    };
    guestPage.on('dialog', onDialog);
    consolePage.on('dialog', onDialog);

    // Fetch target dish to test both SSR cache staleness and XSS note rendering
    const menuRes = await fetch(`${API_URL}/v1/public/venues/spiceco/menu`);
    const menuJson = (await menuRes.json()) as {
      menus: Array<{
        categories: Array<{ items: Array<{ id: string; name: string; basePriceMinor: number; isAvailable: boolean }> }>;
      }>;
    };
    const sampleDish = menuJson.menus
      .flatMap((m) => m.categories)
      .flatMap((c) => c.items)
      .find((i) => i.isAvailable);
    if (sampleDish === undefined) {
      throw new Error('No available sample dish found');
    }

    try {
      await signInConsolePage(consolePage, CONSOLE_URL, 'manager@spiceco.local', 'TableFlowDevPass123!');

      await guestPage.goto(`${GUEST_URL}/t/T01?k=${encodeURIComponent(k)}`);
      const dishCard = guestPage.locator('article', { hasText: sampleDish.name }).first();
      await expect(dishCard).toBeVisible();

      const xssMarker = '<img src=x onerror="window.__xss=1">';
      // Open item detail via Select button, add with XSS payload in Special instructions, then submit order
      await dishCard.getByRole('button', { name: 'Select' }).click();
      const dialog = guestPage.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('Special instructions').fill(xssMarker);
      await dialog.getByRole('button', { name: /Add to cart/i }).click();
      await expect(dialog).toBeHidden();

      await guestPage.getByRole('button', { name: 'View Cart & Orders' }).click();
      await guestPage.getByRole('button', { name: /Place order/i }).click();
      await expect(guestPage.getByText('Order sent to staff!')).toBeVisible();

      // Switch console to Orders tab, verify literal escaped text, confirm into KDS and verify escaped there too
      await consolePage.getByRole('button', { name: 'Orders', exact: true }).click();
      const orderCard = consolePage.locator('article', { hasText: '(T01)' }).first();
      await expect(orderCard).toBeVisible();
      await expect(orderCard).toContainText(xssMarker);
      await orderCard.getByRole('button', { name: /Confirm & Fire/i }).click();

      await consolePage.getByRole('button', { name: 'KDS', exact: true }).click();
      const kdsCard = consolePage.locator('article', { hasText: 'T01' }).first();
      await expect(kdsCard).toBeVisible();
      await expect(kdsCard).toContainText(xssMarker);

      const [guestXssFlag, consoleXssFlag] = await Promise.all([
        guestPage.evaluate(() => (window as { __xss?: unknown }).__xss),
        consolePage.evaluate(() => (window as { __xss?: unknown }).__xss),
      ]);
      expect(sawDialog).toBe(false);
      expect(guestXssFlag).toBeUndefined();
      expect(consoleXssFlag).toBeUndefined();

      // 3. SSR Pre-fetch + 3s Redis cache staleness check:
      // Warm public menu cache, toggle dish 86 via Admin API, reload SSR /t/T01 immediately (<= 3s) and verify Sold out renders
      await fetch(`${API_URL}/v1/public/venues/spiceco/menu`);
      const tEdit = performance.now();
      const patch86 = await fetch(`${API_URL}/v1/admin/items/${sampleDish.id}/availability`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${ownerAuth.accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ isAvailable: false }),
      });
      expect(patch86.status).toBe(200);

      await guestPage.goto(`${GUEST_URL}/t/T01?k=${encodeURIComponent(k)}`);
      const reloadedCard = guestPage.locator('article', { hasText: sampleDish.name }).first();
      await expect(reloadedCard).toBeVisible();
      await expect(reloadedCard.getByRole('button', { name: 'Sold out' })).toBeDisabled();
      const totalReloadMs = performance.now() - tEdit;
      expect(totalReloadMs).toBeLessThan(3000);
    } finally {
      await fetch(`${API_URL}/v1/admin/items/${sampleDish.id}/availability`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${ownerAuth.accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ isAvailable: true }),
      }).catch(() => undefined);
      await guestCtx.close();
      await consoleCtx.close();
    }
  });
});
