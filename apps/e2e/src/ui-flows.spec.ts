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

test.describe('P1 86-Sync, P2 FloorEditor Persistence & P9 Two-Browser Games E2E', () => {
  let pool: pg.Pool;
  let qrUrls: Record<string, string>;

  test.beforeAll(async () => {
    pool = createAdminPool();
    await pool.query(
      `UPDATE menu_items SET is_available = true, updated_at = NOW()
       WHERE id IN (
         SELECT item_id FROM item_translations WHERE name = 'Dahi Puri Chaat'
       )`,
    );
    await resetDemoActiveState(pool);
    const owner = await apiLogin('owner@spiceco.local', STAFF_PASS);
    qrUrls = await fetchTableQrUrls(owner.accessToken);
  });

  test.afterAll(async () => {
    await pool.query(
      `UPDATE menu_items SET is_available = true, updated_at = NOW()
       WHERE id IN (
         SELECT item_id FROM item_translations WHERE name = 'Dahi Puri Chaat'
       )`,
    );
    await pool.query(`DELETE FROM game_players`);
    await pool.query(`DELETE FROM game_rooms`);
    await resetDemoActiveState(pool);
    await pool.end();
  });

  test('propagates Admin 86 availability toggle live to Guest menu and updates Floor table ops', async ({
    browser,
  }) => {
    const t11Url = qrUrls['T11'];
    if (t11Url === undefined) {
      throw new Error('Missing QR URL for T11');
    }

    const mgrCtx = await browser.newContext();
    const guestCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const manager = await mgrCtx.newPage();
    const guest = await guestCtx.newPage();

    try {
      await signInConsolePage(manager, `${CONSOLE_URL}/admin`, 'manager@spiceco.local', STAFF_PASS);
      await manager.getByRole('button', { name: 'Admin', exact: true }).click();
      const chaatAdminCard = manager.locator('article', { hasText: 'Dahi Puri Chaat' }).first();
      await expect(chaatAdminCard).toBeVisible();

      await guest.goto(t11Url);
      const chaatGuestCard = guest.locator('article', { hasText: 'Dahi Puri Chaat' }).first();
      await expect(chaatGuestCard).toBeVisible();
      await expect(chaatGuestCard.getByRole('button', { name: 'Select' })).toBeEnabled();

      // Admin marks dish 86 -> Guest receives menu.availability_changed over Socket.IO cleanly
      const patch86Promise = manager.waitForResponse(
        (res) => res.url().includes('/availability') && res.status() === 200,
      );
      await chaatAdminCard.getByRole('button', { name: /86 \(Mark Out of Stock\)/i }).click();
      await patch86Promise;

      const soldOutBtn = chaatGuestCard.getByRole('button', { name: 'Sold out' });
      await expect(soldOutBtn).toBeVisible();
      await expect(soldOutBtn).toBeDisabled();

      // Restore dish -> Guest updates back to Select enabled
      const restorePromise = manager.waitForResponse(
        (res) => res.url().includes('/availability') && res.status() === 200,
      );
      await chaatAdminCard.getByRole('button', { name: 'Restore Available' }).click();
      await restorePromise;
      await expect(chaatGuestCard.getByRole('button', { name: 'Select' })).toBeEnabled();

      // P2: FloorEditor nudge table X coordinate & rotate QR key on T18
      await manager.getByRole('button', { name: 'Floor', exact: true }).click();
      await expect(manager.getByRole('region', { name: 'Floor editor and QR manager' })).toBeVisible();

      const beforeRow = await pool.query<{ x: number }>(
        `SELECT x FROM tables WHERE code = 'T12' LIMIT 1`,
      );
      const startX = beforeRow.rows[0]?.x ?? 0;

      await manager.locator('g[data-table-code="T12"]').click();
      const movePromise = manager.waitForResponse(
        (res) => res.url().includes('/v1/admin/tables/') && res.request().method() === 'PATCH' && res.status() === 200,
      );
      await manager.getByRole('button', { name: 'Nudge Right (+20px)' }).click();
      await movePromise;

      const afterMove = await pool.query<{ x: number }>(
        `SELECT x FROM tables WHERE code = 'T12' LIMIT 1`,
      );
      expect(afterMove.rows[0]?.x).toBe(startX + 20);

      // Restore T12 original x in DB after verifying persistence
      await pool.query(`UPDATE tables SET x = $1 WHERE code = 'T12'`, [startX]);

      // Rotate QR Key on unused table T18 -> verify incremented key version
      const beforeT18 = await pool.query<{ key_version: number }>(
        `SELECT k.key_version
         FROM table_qr_keys k
         JOIN tables t ON t.id = k.table_id
         WHERE t.code = 'T18' AND k.active = true
         LIMIT 1`,
      );
      const t18StartVer = beforeT18.rows[0]?.key_version ?? 1;

      await manager.locator('g[data-table-code="T18"]').click();
      const rotatePromise = manager.waitForResponse(
        (res) => res.url().includes('/qr/rotate') && res.status() === 200,
      );
      await manager.getByRole('button', { name: 'Rotate QR Key' }).click();
      await rotatePromise;

      const afterT18 = await pool.query<{ key_version: number }>(
        `SELECT k.key_version
         FROM table_qr_keys k
         JOIN tables t ON t.id = k.table_id
         WHERE t.code = 'T18' AND k.active = true
         LIMIT 1`,
      );
      expect(afterT18.rows[0]?.key_version).toBe(t18StartVer + 1);
    } finally {
      await mgrCtx.close();
      await guestCtx.close();
    }
  });

  test('synchronizes 2-browser cross-table Tic-Tac-Toe moves in real time via Socket.IO', async ({
    browser,
  }) => {
    const t13Url = qrUrls['T13'];
    const t14Url = qrUrls['T14'];
    if (t13Url === undefined || t14Url === undefined) {
      throw new Error('Missing QR URLs for T13/T14');
    }

    const ctxA = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const ctxB = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const guestA = await ctxA.newPage();
    const guestB = await ctxB.newPage();

    try {
      await guestA.goto(t13Url);
      await guestB.goto(t14Url);
      await expect(guestA.getByRole('button', { name: 'Wi-Fi & Games' })).toBeVisible();
      await expect(guestB.getByRole('button', { name: 'Wi-Fi & Games' })).toBeVisible();

      // Guest A hosts cross-table Tic-Tac-Toe lobby
      await guestA.getByRole('button', { name: 'Wi-Fi & Games' }).click();
      const dialogA = guestA.getByRole('dialog');
      await dialogA.getByRole('button', { name: 'Play Games' }).click();
      await dialogA.getByRole('button', { name: 'Host Cross-Table Match' }).click();
      await expect(dialogA.getByText('Tic-Tac-Toe (lobby)')).toBeVisible();

      // Guest B opens Engage & joins open lobby
      await guestB.getByRole('button', { name: 'Wi-Fi & Games' }).click();
      const dialogB = guestB.getByRole('dialog');
      await dialogB.getByRole('button', { name: 'Play Games' }).click();
      const joinBtn = dialogB.getByRole('button', { name: /Join tictactoe \(cross_table\)/i }).first();
      await expect(joinBtn).toBeVisible();
      await joinBtn.click();

      await expect(dialogB.getByText('Tic-Tac-Toe (active)')).toBeVisible();
      await expect(dialogA.getByText('Tic-Tac-Toe (active)')).toBeVisible();

      // Guest A plays cell 1 -> X appears on both screens via WS game.state
      await dialogA.getByRole('button', { name: 'Play 1', exact: true }).click();
      await expect(dialogA.getByRole('button', { name: 'X', exact: true })).toHaveCount(1);
      await expect(dialogB.getByRole('button', { name: 'X', exact: true })).toHaveCount(1);

      // Guest B plays cell 2 -> O appears on both screens via WS game.state
      await dialogB.getByRole('button', { name: 'Play 2', exact: true }).click();
      await expect(dialogB.getByRole('button', { name: 'O', exact: true })).toHaveCount(1);
      await expect(dialogA.getByRole('button', { name: 'O', exact: true })).toHaveCount(1);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('rotates guest session cookie cleanly when one browser scans T15 then T16 and stores no token in localStorage', async ({
    browser,
  }) => {
    const t15Url = qrUrls['T15'];
    const t16Url = qrUrls['T16'];
    if (t15Url === undefined || t16Url === undefined) {
      throw new Error('Missing QR URLs for T15/T16');
    }

    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    try {
      const resolveT15 = page.waitForResponse(
        (res) => res.url().includes('/v1/guest/sessions/resolve') && res.status() === 200,
      );
      await page.goto(t15Url);
      await resolveT15;
      await expect(page.getByText('Smoked Paneer Tikka')).toBeVisible();
      await expect(page.getByText('0 items')).toBeVisible();
      const firstCookie = (await ctx.cookies()).find((c) => c.name === 'tf_guest')?.value ?? '';
      expect(firstCookie.length).toBeGreaterThan(10);

      // Verify zero guest session tokens leaked to localStorage (§1.7)
      const lsKeys = await page.evaluate(() => Object.keys(window.localStorage));
      expect(lsKeys.some((k) => k.includes('tf_guest_token'))).toBe(false);

      // Add item on T15
      const cardT15 = page.locator('article', { hasText: 'Smoked Paneer Tikka' }).first();
      await cardT15.getByRole('button', { name: 'Select' }).click();
      await page.getByRole('dialog').getByRole('button', { name: /Add to cart/i }).click();
      await expect(page.getByText('1 item')).toBeVisible();

      // Same browser navigates to T16 -> cookie rotates to T16, cart is fresh (not T15's cart)
      const resolveT16 = page.waitForResponse(
        (res) => res.url().includes('/v1/guest/sessions/resolve') && res.status() === 200,
      );
      await page.goto(t16Url);
      await resolveT16;
      await expect(page.getByText('Dahi Puri Chaat')).toBeVisible();
      await expect(page.getByText('0 items')).toBeVisible();
      const secondCookie = (await ctx.cookies()).find((c) => c.name === 'tf_guest')?.value ?? '';
      expect(secondCookie.length).toBeGreaterThan(10);
      expect(secondCookie).not.toBe(firstCookie);
    } finally {
      await ctx.close();
    }
  });
});
