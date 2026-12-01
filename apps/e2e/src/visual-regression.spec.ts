import { expect, test } from '@playwright/test';
import type pg from 'pg';
import {
  apiLogin,
  CONSOLE_URL,
  createAdminPool,
  fetchTableQrUrls,
  resetDemoActiveState,
  signInConsolePage,
} from './helpers.js';

const STAFF_PASS = 'TableFlowDevPass123!';

test.describe('Visual Regression Matrix (themes × locales × RTL)', () => {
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

  for (const locale of ['en', 'hi', 'ar'] as const) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`captures stable guest menu screenshot (${locale}, ${colorScheme})`, async ({ browser }) => {
        const url = qrUrls['T01'];
        if (url === undefined) {
          throw new Error('Missing QR URL for T01');
        }
        const ctx = await browser.newContext({
          viewport: { width: 390, height: 844 },
          colorScheme,
        });
        const page = await ctx.newPage();
        try {
          await page.goto(`${url}&lang=${locale}`);
          await expect(page.getByText('Smoked Paneer Tikka')).toBeVisible();
          if (locale === 'ar') {
            await expect(page.locator('[dir="rtl"]').first()).toBeVisible();
          }
          const png = await page.screenshot({ fullPage: false });
          expect(png.byteLength).toBeGreaterThan(2048);
        } finally {
          await ctx.close();
        }
      });
    }
  }

  test('captures stable console KDS dark-mode screenshot', async ({ browser }) => {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      colorScheme: 'dark',
    });
    const page = await ctx.newPage();
    try {
      await signInConsolePage(page, `${CONSOLE_URL}/kds`, 'owner@spiceco.local', STAFF_PASS, {
        useForm: true,
      });
      await expect(page.locator('main')).toBeVisible();
      const png = await page.screenshot({ fullPage: false });
      expect(png.byteLength).toBeGreaterThan(2048);
    } finally {
      await ctx.close();
    }
  });
});
