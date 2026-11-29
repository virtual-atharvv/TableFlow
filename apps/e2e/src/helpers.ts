import { expect, type Page } from '@playwright/test';
import pg from 'pg';

export const API_URL = 'http://localhost:4000';
export const GUEST_URL = 'http://localhost:3000';
export const CONSOLE_URL = 'http://localhost:5173';

export function createAdminPool(): pg.Pool {
  const connectionString =
    process.env['DIRECT_DATABASE_URL'] ??
    'postgresql://tableflow:tableflow@127.0.0.1:5432/tableflow';
  return new pg.Pool({ connectionString });
}

export async function resetDemoActiveState(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(`SELECT set_config('app.system_bypass', 'on', false)`);
    await client.query(
      `UPDATE service_requests
       SET status = 'resolved', resolved_at = COALESCE(resolved_at, NOW())
       WHERE status IN ('open', 'acknowledged', 'escalated')`,
    );
    await client.query(
      `UPDATE order_items
       SET status = 'served', served_at = COALESCE(served_at, NOW()), updated_at = NOW()
       WHERE status IN ('pending', 'fired', 'preparing', 'ready')`,
    );
    await client.query(
      `UPDATE orders
       SET status = 'completed', updated_at = NOW()
       WHERE status IN ('submitted', 'confirmed', 'in_progress', 'ready')`,
    );
    await client.query(
      `UPDATE table_sessions
       SET status = 'closed', closed_at = COALESCE(closed_at, NOW()), updated_at = NOW()
       WHERE status IN ('open', 'ordering', 'paying')`,
    );
    await client.query(
      `UPDATE tables SET status = 'free', updated_at = NOW() WHERE status <> 'free'`,
    );
  } finally {
    client.release();
  }
}

export async function apiLogin(
  email: string,
  password: string,
): Promise<{
  readonly accessToken: string;
  readonly actor: { readonly venueId: string | null; readonly tenantId: string };
}> {
  const res = await fetch(`${API_URL}/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    throw new Error(`Login failed for ${email}: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as {
    accessToken: string;
    actor: { venueId: string | null; tenantId: string };
  };
}

export async function fetchTableQrUrls(ownerToken: string): Promise<Record<string, string>> {
  const res = await fetch(`${API_URL}/v1/admin/floors`, {
    headers: { authorization: `Bearer ${ownerToken}` },
  });
  if (!res.ok) {
    throw new Error(`Failed to load floors/QR keys: ${res.status} ${await res.text()}`);
  }
  const data = (await res.json()) as {
    tables: ReadonlyArray<{ code: string; qrUrl: string | null }>;
  };
  const map: Record<string, string> = {};
  for (const t of data.tables) {
    if (t.qrUrl !== null) {
      map[t.code] = t.qrUrl;
    }
  }
  return map;
}

export async function signInConsolePage(
  page: Page,
  targetUrl: string,
  email: string,
  password: string,
): Promise<void> {
  await page.goto(targetUrl);
  const signOutBtn = page.getByRole('button', { name: /Sign Out/i });
  const heading = page.getByRole('heading', { name: 'Staff Sign In' });
  await expect(heading.or(signOutBtn)).toBeVisible();
  if (await heading.isVisible()) {
    await page.getByLabel('Staff Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign In' }).click();
    await expect(signOutBtn).toBeVisible();
  }
}

export async function addDishToCart(page: Page, dishName: string): Promise<void> {
  const card = page.locator('article', { hasText: dishName }).first();
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Select' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /Add to cart/i }).click();
  await expect(dialog).toBeHidden();
}

export function percentile(sortedValues: readonly number[], p: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1),
  );
  return sortedValues[idx] ?? 0;
}
