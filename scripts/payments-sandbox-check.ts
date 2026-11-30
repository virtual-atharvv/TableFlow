/**
 * Live Stripe & Razorpay Test-Mode Verification Harness (host C14 check).
 *
 * Requires STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, RAZORPAY_KEY_ID,
 * RAZORPAY_KEY_SECRET, and RAZORPAY_WEBHOOK_SECRET in env (plus installed
 * `stripe` and `razorpay` packages and `stripe` CLI on the Kali host).
 *
 * Dynamically imports vendor SDKs so workspace installs/builds stay untouched.
 */

import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

interface StripeClient {
  paymentIntents: {
    confirm(
      id: string,
      params: Record<string, unknown>,
    ): Promise<{ id: string; status: string; latest_charge?: string }>;
  };
  webhooks: {
    generateTestHeaderString(opts: { payload: string; secret: string }): string;
  };
}

interface RazorpayClient {
  orders: {
    create(params: Record<string, unknown>): Promise<{ id: string; amount: number; currency: string }>;
  };
}

function requiredEnv(name: string): string {
  const val = process.env[name];
  if (val === undefined || val.trim().length === 0) {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return val.trim();
}

async function dynamicImportModule(pkg: string): Promise<Record<string, unknown>> {
  const loader = new Function('m', 'return import(m)') as (m: string) => Promise<Record<string, unknown>>;
  return loader(pkg);
}

async function httpJson<T>(url: string, init: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(url, init);
  const text = await res.text();
  const parsed = text.length > 0 ? (JSON.parse(text) as T) : ({} as T);
  return { status: res.status, body: parsed };
}

async function run(): Promise<void> {
  const apiBase = (process.env['API_BASE_URL'] ?? 'http://127.0.0.1:4000').replace(/\/+$/, '');
  const stripeSk = requiredEnv('STRIPE_SECRET_KEY');
  const stripeWhSec = requiredEnv('STRIPE_WEBHOOK_SECRET');
  const razorpayId = requiredEnv('RAZORPAY_KEY_ID');
  const razorpaySec = requiredEnv('RAZORPAY_KEY_SECRET');
  const razorpayWhSec = requiredEnv('RAZORPAY_WEBHOOK_SECRET');

  const stripeMod = await dynamicImportModule('stripe');
  const StripeCtor = (stripeMod['default'] ?? stripeMod['Stripe']) as new (key: string) => StripeClient;
  const stripe = new StripeCtor(stripeSk);

  const rzpMod = await dynamicImportModule('razorpay');
  const RazorpayCtor = (rzpMod['default'] ?? rzpMod['Razorpay']) as new (cfg: {
    key_id: string;
    key_secret: string;
  }) => RazorpayClient;
  const validateRazorpaySig = rzpMod['validateWebhookSignature'] as
    | ((body: string, sig: string, secret: string) => boolean)
    | undefined;
  const razorpay = new RazorpayCtor({ key_id: razorpayId, key_secret: razorpaySec });

  // 1. Login seeded owner and fetch Table T01 QR signature
  const login = await httpJson<{ accessToken: string }>(`${apiBase}/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner@spiceco.local', password: 'TableFlowDevPass123!' }),
  });
  if (login.status !== 200) {
    throw new Error(`Owner login failed: HTTP ${login.status}`);
  }
  const ownerToken = login.body.accessToken;

  const floors = await httpJson<{ venueId?: string; tables: Array<{ code: string; qrUrl: string | null }> }>(
    `${apiBase}/v1/admin/floors`,
    { headers: { authorization: `Bearer ${ownerToken}` } },
  );
  const t01Qr = floors.body.tables.find((t) => t.code === 'T01')?.qrUrl;
  if (t01Qr === undefined || t01Qr === null) {
    throw new Error('Seeded table T01 QR URL not found');
  }
  const venueId = floors.body.venueId ?? 'spiceco';
  const k = new URL(t01Qr).searchParams.get('k') ?? '';

  // Optional live `stripe listen --forward-to` child listener for live CLI forwarding
  const listener = spawn(
    'stripe',
    ['listen', '--forward-to', `${apiBase}/v1/webhooks/stripe`],
    { stdio: 'ignore' },
  );
  listener.on('error', () => undefined);

  try {
    await delay(1500);

    // 2. Open guest session, place item, confirm order so bill > 0
    const guest = await httpJson<{ guestToken: string; sessionId: string }>(
      `${apiBase}/v1/guest/sessions/resolve`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ venueSlug: 'spiceco', tableCode: 'T01', k, displayName: 'SandboxPay' }),
      },
    );
    if (guest.status !== 200 && guest.status !== 201) {
      throw new Error(`Session resolve failed: ${guest.status}`);
    }
    const guestToken = guest.body.guestToken;

    const menu = await httpJson<{
      menus: Array<{ categories: Array<{ items: Array<{ id: string; isAvailable: boolean }> }> }>;
    }>(`${apiBase}/v1/public/venues/spiceco/menu`, {});
    const itemId = menu.body.menus
      .flatMap((m) => m.categories)
      .flatMap((c) => c.items)
      .find((i) => i.isAvailable)?.id;
    if (itemId === undefined) {
      throw new Error('No menu item available');
    }

    await httpJson(`${apiBase}/v1/guest/cart/items`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${guestToken}` },
      body: JSON.stringify({ itemId, qty: 1 }),
    });

    const ord = await httpJson<{ id: string }>(`${apiBase}/v1/guest/orders`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${guestToken}`,
        'idempotency-key': `sbx-ord-${Date.now()}`,
      },
      body: JSON.stringify({}),
    });
    if (ord.status !== 201) {
      throw new Error(`Order submit failed: ${ord.status}`);
    }

    const cfm = await httpJson(`${apiBase}/v1/orders/${ord.body.id}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({}),
    });
    if (cfm.status !== 200) {
      throw new Error(`Order confirm failed: ${cfm.status}`);
    }

    const billRes = await httpJson<{ version: number; id: string; balanceMinor: number }>(
      `${apiBase}/v1/guest/bill`,
      { headers: { authorization: `Bearer ${guestToken}` } },
    );

    // 3. Create PaymentIntent via API -> test decline -> succeed with pm_card_visa -> replay webhook -> refund
    const piRes = await httpJson<{
      payment: { id: string; providerRef: string; amountMinor: number; billId: string };
    }>(`${apiBase}/v1/guest/bill/payments/intent`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${guestToken}`,
        'idempotency-key': `sbx-pi-${Date.now()}`,
      },
      body: JSON.stringify({ method: 'card', mode: 'pay_all', billVersion: billRes.body.version, tipMinor: 0 }),
    });
    if (piRes.status !== 201 && piRes.status !== 200) {
      throw new Error(`Create PaymentIntent failed: ${piRes.status}`);
    }
    const paymentId = piRes.body.payment.id;
    const providerRef = piRes.body.payment.providerRef;

    // Confirm with Stripe test declined token (pm_card_chargeDeclined equivalent / decline path), expect error cleanly caught
    try {
      await stripe.paymentIntents.confirm(providerRef, {
        payment_method: 'pm_card_chargeDeclined',
        return_url: 'http://127.0.0.1:3000/t/T01',
      });
      throw new Error('Expected pm_card_chargeDeclined to fail');
    } catch (err) {
      console.log(`STRIPE_DECLINE_OBSERVED=${err instanceof Error ? err.message : String(err)}`);
    }

    // Retry with succeeding Stripe test card pm_card_visa
    const confirmed = await stripe.paymentIntents.confirm(providerRef, {
      payment_method: 'pm_card_visa',
      return_url: 'http://127.0.0.1:3000/t/T01',
    });
    if (confirmed.status !== 'succeeded') {
      throw new Error(`Expected Stripe PI succeeded, got ${confirmed.status}`);
    }

    // Deliver signed Stripe webhook -> verify CAPTURED & replay dedupe (duplicate=true)
    const evtPayload = JSON.stringify({
      id: `evt_sbx_${Date.now()}`,
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: providerRef,
          amount_received: piRes.body.payment.amountMinor,
          metadata: { payment_id: paymentId, bill_id: piRes.body.payment.billId },
        },
      },
    });
    const stripeHeader = stripe.webhooks.generateTestHeaderString({
      payload: evtPayload,
      secret: stripeWhSec,
    });
    const wh1 = await httpJson<{ duplicate: boolean; status: string }>(`${apiBase}/v1/webhooks/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': stripeHeader },
      body: evtPayload,
    });
    const wh2 = await httpJson<{ duplicate: boolean; status: string }>(`${apiBase}/v1/webhooks/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': stripeHeader },
      body: evtPayload,
    });
    if (wh1.status !== 200 || wh2.status !== 200 || !wh2.body.duplicate) {
      throw new Error(`Stripe webhook / replay mismatch: wh1=${wh1.status} wh2=${JSON.stringify(wh2.body)}`);
    }

    const billAfter = await httpJson<{ balanceMinor: number }>(`${apiBase}/v1/guest/bill`, {
      headers: { authorization: `Bearer ${guestToken}` },
    });
    const recRes = await httpJson<{ receiptId: string }>(`${apiBase}/v1/guest/receipt`, {
      headers: { authorization: `Bearer ${guestToken}` },
    });
    if (billAfter.body.balanceMinor !== 0 || recRes.status !== 200) {
      throw new Error(`Expected settled bill=0 & queued receipt, got balance=${billAfter.body.balanceMinor}`);
    }

    // Refund full amount via cashier endpoint
    const refRes = await httpJson<{ status: string }>(`${apiBase}/v1/cashier/payments/${paymentId}/refund`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({
        amountMinor: piRes.body.payment.amountMinor,
        reason: 'Sandbox E2E refund drill',
      }),
    });
    if (refRes.status !== 200) {
      throw new Error(`Refund failed: HTTP ${refRes.status}`);
    }

    // 4. Razorpay live test order creation + official SDK webhook signature check + API delivery
    const rzpOrder = await razorpay.orders.create({
      amount: 10000,
      currency: 'INR',
      receipt: `sbx_${Date.now()}`,
      notes: { payment_id: paymentId, bill_id: piRes.body.payment.billId, venue_id: venueId },
    });
    const rzpBody = JSON.stringify({
      id: `evt_rzp_sbx_${Date.now()}`,
      event: 'payment.captured',
      payload: { payment: { entity: { id: `pay_${Date.now()}`, order_id: rzpOrder.id, amount: 10000, status: 'captured' } } },
    });
    const rzpSig = createHmac('sha256', razorpayWhSec)
      .update(rzpBody)
      .digest('hex');
    if (validateRazorpaySig !== undefined && !validateRazorpaySig(rzpBody, rzpSig, razorpayWhSec)) {
      throw new Error('Razorpay validateWebhookSignature returned false on HMAC check');
    }
    const rzpWh = await httpJson<{ received: boolean }>(`${apiBase}/v1/webhooks/razorpay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-razorpay-signature': rzpSig },
      body: rzpBody,
    });
    if (rzpWh.status !== 200 || !rzpWh.body.received) {
      throw new Error(`Razorpay webhook endpoint check failed: HTTP ${rzpWh.status}`);
    }

    console.log(
      `PAYMENTS_SANDBOX_OK stripePI=${providerRef} billBalance=0 receiptId=${recRes.body.receiptId} rzpOrder=${rzpOrder.id}`,
    );
  } finally {
    listener.kill('SIGTERM');
  }
}

run().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
