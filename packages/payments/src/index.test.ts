import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createPaymentProviderRegistry,
  ManualPaymentProvider,
  type MockPaymentProvider,
  RazorpayPaymentProvider,
  StripePaymentProvider,
} from './index.js';

describe('PaymentProviders & HMAC Webhook Verification', () => {
  it('handles Mock and Manual providers and registry lookup cleanly', async () => {
    const registry = createPaymentProviderRegistry({
      defaultProvider: 'mock',
    });
    const mock = registry.get('mock') as MockPaymentProvider;

    const card = await mock.createIntent({
      paymentId: '019372a1-0000-7000-8000-000000000001',
      billId: '019372a1-0000-7000-8000-000000000002',
      venueId: '019372a1-0000-7000-8000-000000000003',
      amountMinor: 35000,
      tipMinor: 1750,
      currency: 'INR',
      method: 'card',
      idempotencyKey: 'idem-card-1',
    });
    expect(card.status).toBe('pending');
    expect(card.clientSecret).toContain('mock_secret_');
    expect((await mock.fetchStatus(card.providerRef)).status).toBe('captured');

    const cash = await mock.createIntent({
      paymentId: '019372a1-0000-7000-8000-000000000004',
      billId: '019372a1-0000-7000-8000-000000000002',
      venueId: '019372a1-0000-7000-8000-000000000003',
      amountMinor: 10000,
      tipMinor: 0,
      currency: 'INR',
      method: 'cash',
      idempotencyKey: 'idem-cash-1',
    });
    expect(cash.status).toBe('awaiting_cash');

    const transfer = await mock.createIntent({
      paymentId: '019372a1-0000-7000-8000-000000000005',
      billId: '019372a1-0000-7000-8000-000000000002',
      venueId: '019372a1-0000-7000-8000-000000000003',
      amountMinor: 10000,
      tipMinor: 0,
      currency: 'INR',
      method: 'bank_transfer',
      idempotencyKey: 'idem-bt-1',
    });
    expect(transfer.status).toBe('awaiting_transfer');

    const refund = await mock.refund({
      providerRef: card.providerRef,
      amountMinor: 5000,
      reason: 'Adjusted item',
    });
    expect(refund.status).toBe('succeeded');

    const manual = new ManualPaymentProvider();
    const manIntent = await manual.createIntent({
      paymentId: 'p1',
      billId: 'b1',
      venueId: 'v1',
      amountMinor: 100,
      tipMinor: 0,
      currency: 'INR',
      method: 'cash',
      idempotencyKey: 'k1',
    });
    expect(manIntent.status).toBe('awaiting_cash');
    expect(() => manual.verifyWebhook()).toThrow();
  });

  it('verifies Stripe t=...,v1=... HMAC-SHA256 webhook signatures and rejects forgeries/expired timestamps', () => {
    const whSecret = 'whsec_test_stripe_secret_32_chars_min';
    const stripe = new StripePaymentProvider('', whSecret, 300);
    const rawBody = JSON.stringify({
      id: 'evt_stripe_1',
      type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_123' } },
    });
    const ts = 1_764_320_000;
    const sig = createHmac('sha256', whSecret).update(`${ts}.${rawBody}`, 'utf8').digest('hex');

    const verified = stripe.verifyWebhook({
      rawBody,
      signatureHeader: `t=${ts},v1=${sig}`,
      nowEpochSeconds: ts + 10,
    });
    expect(verified.status).toBe('captured');
    expect(verified.providerRef).toBe('pi_123');

    expect(() =>
      stripe.verifyWebhook({
        rawBody,
        signatureHeader: `t=${ts},v1=${'0'.repeat(64)}`,
        nowEpochSeconds: ts + 10,
      }),
    ).toThrow(/Invalid Stripe webhook signature/);

    expect(() =>
      stripe.verifyWebhook({
        rawBody,
        signatureHeader: `t=${ts},v1=${sig}`,
        nowEpochSeconds: ts + 500,
      }),
    ).toThrow(/tolerance/);
  });

  it('verifies Razorpay X-Razorpay-Signature HMAC-SHA256 webhook signatures cleanly', () => {
    const whSecret = 'rzp_whsec_test_secret_123456';
    const rzp = new RazorpayPaymentProvider('', '', whSecret);
    const rawBody = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_1', order_id: 'order_99' } } },
    });
    const sig = createHmac('sha256', whSecret).update(rawBody, 'utf8').digest('hex');

    const verified = rzp.verifyWebhook({ rawBody, signatureHeader: sig });
    expect(verified.status).toBe('captured');
    expect(verified.providerRef).toBe('order_99');

    expect(() => rzp.verifyWebhook({ rawBody, signatureHeader: 'bad-sig' })).toThrow(
      /Invalid Razorpay webhook signature/,
    );
  });
});
