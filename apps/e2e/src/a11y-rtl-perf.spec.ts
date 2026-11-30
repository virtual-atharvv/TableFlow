import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type pg from 'pg';
import {
  addDishToCart,
  apiLogin,
  CONSOLE_URL,
  createAdminPool,
  fetchTableQrUrls,
  resetDemoActiveState,
  signInConsolePage,
} from './helpers.js';

const STAFF_PASS = 'TableFlowDevPass123!';

test.describe('Browser Accessibility (axe with color-contrast), RTL Smoke, & Web Vitals Budgets', () => {
  let pool: pg.Pool;
  let qrUrls: Record<string, string>;

  test.beforeAll(async () => {
    pool = createAdminPool();
    await resetDemoActiveState(pool);
    const owner = await apiLogin('owner@spiceco.local', STAFF_PASS);
    qrUrls = await fetchTableQrUrls(owner.accessToken);
  });

  test.afterAll(async () => {
    await resetDemoActiveState(pool);
    await pool.end();
  });

  test('passes real browser axe-core (color-contrast enabled) across Guest & Console screens', async ({
    browser,
  }) => {
    const t08Url = qrUrls['T08'];
    if (t08Url === undefined) {
      throw new Error('Missing QR URL for T08');
    }

    const guestCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const staffCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const guest = await guestCtx.newPage();
    const staff = await staffCtx.newPage();

    try {
      await guest.goto(t08Url);
      await expect(guest.getByText('Smoked Paneer Tikka')).toBeVisible();

      const guestMenuAxe = await new AxeBuilder({ page: guest }).analyze();
      expect(guestMenuAxe.violations).toEqual([]);

      await addDishToCart(guest, 'Smoked Paneer Tikka');
      await guest.getByRole('button', { name: 'View Cart & Orders' }).click();
      await expect(guest.getByRole('dialog')).toBeVisible();
      const guestCartAxe = await new AxeBuilder({ page: guest }).analyze();
      expect(guestCartAxe.violations).toEqual([]);
      await guest.getByRole('button', { name: 'Close cart and orders' }).click();

      await guest.getByRole('button', { name: 'Pay / Split Bill' }).click();
      await expect(guest.getByRole('dialog')).toBeVisible();
      const guestBillAxe = await new AxeBuilder({ page: guest }).analyze();
      expect(guestBillAxe.violations).toEqual([]);

      await signInConsolePage(staff, `${CONSOLE_URL}/orders`, 'owner@spiceco.local', STAFF_PASS, {
        useForm: true,
      });
      for (const tab of ['Floor', 'Orders', 'KDS', 'Cashier', 'Admin'] as const) {
        await staff.getByRole('button', { name: tab, exact: true }).click();
        await expect(staff.locator('main')).toBeVisible();
        const tabAxe = await new AxeBuilder({ page: staff }).analyze();
        expect(tabAxe.violations).toEqual([]);
      }
    } finally {
      await guestCtx.close();
      await staffCtx.close();
    }
  });

  test('renders Arabic RTL layout with dir="rtl" and zero horizontal overflow on mobile', async ({
    browser,
  }) => {
    const t09Url = qrUrls['T09'];
    if (t09Url === undefined) {
      throw new Error('Missing QR URL for T09');
    }

    const rtlCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await rtlCtx.newPage();
    try {
      await page.goto(`${t09Url}&lang=ar`);
      await expect(page.getByText('Smoked Paneer Tikka')).toBeVisible();

      const rtlRoot = page.locator('[dir="rtl"]').first();
      await expect(rtlRoot).toBeVisible();
      const computedDir = await rtlRoot.evaluate(
        (el) => window.getComputedStyle(el).direction,
      );
      expect(computedDir).toBe('rtl');

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
    } finally {
      await rtlCtx.close();
    }
  });

  test('meets guest menu route Core Web Vitals & JS payload budgets under CDP Slow 4G + 4x CPU throttling', async ({
    browser,
    browserName,
  }) => {
    const t10Url = qrUrls['T10'];
    if (t10Url === undefined) {
      throw new Error('Missing QR URL for T10');
    }

    const perfCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await perfCtx.newPage();
    const cdp = browserName === 'chromium' ? await perfCtx.newCDPSession(page) : null;
    try {
      if (cdp !== null) {
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', {
          offline: false,
          downloadThroughput: (1.6 * 1024 * 1024) / 8, // 1.6 Mbps Slow 4G
          uploadThroughput: (750 * 1024) / 8, // 750 Kbps
          latency: 150, // 150 ms RTT
        });
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      }

      await page.addInitScript(() => {
        const w = window as unknown as {
          __tfCls: number;
          __tfLcp: number;
          __tfInpMax: number;
        };
        w.__tfCls = 0;
        w.__tfLcp = 0;
        w.__tfInpMax = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as unknown as Array<{
            hadRecentInput?: boolean;
            value?: number;
          }>) {
            if (!entry.hadRecentInput && typeof entry.value === 'number') {
              w.__tfCls += entry.value;
            }
          }
        }).observe({ type: 'layout-shift', buffered: true });
        new PerformanceObserver((list) => {
          const entries = list.getEntries();
          const last = entries[entries.length - 1];
          if (last !== undefined) {
            w.__tfLcp = Math.round(last.startTime);
          }
        }).observe({ type: 'largest-contentful-paint', buffered: true });
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as unknown as Array<{
            interactionId?: number;
            duration?: number;
          }>) {
            if (typeof entry.duration === 'number') {
              w.__tfInpMax = Math.max(w.__tfInpMax, Math.round(entry.duration));
            }
          }
        }).observe({ type: 'event', buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
      });

      await page.goto(t10Url, { waitUntil: 'load' });
      await expect(page.getByText('Smoked Paneer Tikka')).toBeVisible();

      // Trigger real user interaction under 4x CPU throttling to capture INP & finalize LCP
      await page.getByRole('button', { name: 'Veg', exact: true }).click();
      await page.waitForTimeout(100);

      const metrics = await page.evaluate(() => {
        const nav = performance.getEntriesByType('navigation')[0] as
          | PerformanceNavigationTiming
          | undefined;
        const paints = performance.getEntriesByType('paint');
        const fcp = paints.find((p) => p.name === 'first-contentful-paint')?.startTime ?? 0;
        const scripts = (
          performance.getEntriesByType('resource') as PerformanceResourceTiming[]
        ).filter((r) => r.initiatorType === 'script');
        const totalJsBytes = scripts.reduce((sum, s) => sum + (s.transferSize || s.encodedBodySize || 0), 0);
        const w = window as unknown as {
          __tfLcp?: number;
          __tfCls?: number;
          __tfInpMax?: number;
        };
        return {
          ttfbMs: nav ? Math.round(nav.responseStart - nav.requestStart) : 0,
          domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : 0,
          fcpMs: Math.round(fcp),
          lcpMs: (w.__tfLcp ?? 0) > 0 ? (w.__tfLcp ?? 0) : Math.round(fcp),
          inpMs: w.__tfInpMax ?? 0,
          cls: Number((w.__tfCls ?? 0).toFixed(4)),
          jsTransferBytes: totalJsBytes,
          scriptCount: scripts.length,
        };
      });

      console.log(`GUEST_THROTTLED_PERF_METRICS ${JSON.stringify(metrics)}`);
      expect(metrics.lcpMs).toBeLessThanOrEqual(2000);
      expect(metrics.inpMs).toBeLessThanOrEqual(200);
      expect(metrics.cls).toBeLessThanOrEqual(0.05);
      expect(metrics.jsTransferBytes).toBeLessThanOrEqual(150 * 1024);
    } finally {
      await cdp?.detach().catch(() => undefined);
      await perfCtx.close();
    }
  });
});
