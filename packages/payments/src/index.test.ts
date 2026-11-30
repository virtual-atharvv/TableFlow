import { createHmac, randomBytes } from 'node:crypto';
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
    const whSecret = `whsec_${randomBytes(16).toString('hex')}`;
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
    const whSecret = `rzp_whsec_${randomBytes(12).toString('hex')}`;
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

  it('handles missing credentials, Stripe/Razorpay HTTP calls via fetch, and webhook variants', async () => {
    const emptyStripe = new StripePaymentProvider('', '');
    await expect(
      emptyStripe.createIntent({
        paymentId: 'p1',
        billId: 'b1',
        venueId: 'v1',
        amountMinor: 100,
        tipMinor: 0,
        currency: 'USD',
        method: 'card',
        idempotencyKey: 'k1',
      }),
    ).rejects.toThrow(/Stripe secret key/);
    await expect(emptyStripe.fetchStatus('pi_1')).rejects.toThrow(/Stripe secret key/);
    await expect(
      emptyStripe.refund({ providerRef: 'pi_1', amountMinor: 50, reason: 'r' }),
    ).rejects.toThrow(/Stripe secret key/);
    expect(() =>
      emptyStripe.verifyWebhook({ rawBody: '{}', signatureHeader: 't=1,v1=a' }),
    ).toThrow(/webhook secret/);

    const emptyRzp = new RazorpayPaymentProvider('', '', '');
    await expect(
      emptyRzp.createIntent({
        paymentId: 'p1',
        billId: 'b1',
        venueId: 'v1',
        amountMinor: 100,
        tipMinor: 0,
        currency: 'INR',
        method: 'upi',
        idempotencyKey: 'k1',
      }),
    ).rejects.toThrow(/Razorpay credentials/);
    await expect(emptyRzp.fetchStatus('order_1')).rejects.toThrow(/Razorpay credentials/);
    await expect(
      emptyRzp.refund({ providerRef: 'order_1', amountMinor: 50, reason: 'r' }),
    ).rejects.toThrow(/Razorpay credentials/);
    expect(() => emptyRzp.verifyWebhook({ rawBody: '{}', signatureHeader: 'sig' })).toThrow(
      /webhook secret/,
    );

    const originalFetch = globalThis.fetch;
    try {
      const stripe = new StripePaymentProvider('sk_test_1', 'whsec_test_1');
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ id: 'pi_99', client_secret: 'cs_99', status: 'succeeded' }),
          { status: 200 },
        )) as typeof fetch;
      const sIntent = await stripe.createIntent({
        paymentId: 'p1',
        billId: 'b1',
        venueId: 'v1',
        amountMinor: 1000,
        tipMinor: 100,
        currency: 'USD',
        method: 'card',
        idempotencyKey: 'idem1',
      });
      expect(sIntent.providerRef).toBe('pi_99');
      expect((await stripe.fetchStatus('pi_99')).status).toBe('captured');
      expect((await stripe.refund({ providerRef: 'pi_99', amountMinor: 100, reason: 'adj' })).status).toBe('succeeded');

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ status: 'requires_capture' }), { status: 200 })) as typeof fetch;
      expect((await stripe.fetchStatus('pi_rc')).status).toBe('authorized');

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ status: 'canceled' }), { status: 200 })) as typeof fetch;
      expect((await stripe.fetchStatus('pi_can')).status).toBe('expired');

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: { message: 'Declined' } }), { status: 400 })) as typeof fetch;
      await expect(
        stripe.createIntent({
          paymentId: 'p1',
          billId: 'b1',
          venueId: 'v1',
          amountMinor: 100,
          tipMinor: 0,
          currency: 'USD',
          method: 'card',
          idempotencyKey: 'idem2',
        }),
      ).rejects.toThrow(/Declined/);

      const rzp = new RazorpayPaymentProvider('rzp_id', 'rzp_sec', 'rzp_whsec');
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ id: 'order_77', status: 'paid' }), { status: 200 })) as typeof fetch;
      const rIntent = await rzp.createIntent({
        paymentId: 'p2',
        billId: 'b2',
        venueId: 'v1',
        amountMinor: 5000,
        tipMinor: 0,
        currency: 'INR',
        method: 'upi',
        idempotencyKey: 'idem3',
      });
      expect(rIntent.providerRef).toBe('order_77');
      expect((await rzp.fetchStatus('order_77')).status).toBe('captured');
      expect((await rzp.refund({ providerRef: 'order_77', amountMinor: 500, reason: 'adj' })).refundRef).toBe('order_77');

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: { description: 'Bad key' } }), { status: 400 })) as typeof fetch;
      await expect(
        rzp.createIntent({
          paymentId: 'p3',
          billId: 'b3',
          venueId: 'v1',
          amountMinor: 100,
          tipMinor: 0,
          currency: 'INR',
          method: 'upi',
          idempotencyKey: 'idem4',
        }),
      ).rejects.toThrow(/Bad key/);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const mock = createPaymentProviderRegistry({ defaultProvider: 'mock' }).get('mock') as MockPaymentProvider;
    mock.setMockStatus('mock_pi_x', 'failed');
    expect((await mock.fetchStatus('mock_pi_x')).status).toBe('failed');
    expect((await mock.fetchStatus('mock_pi_unknown')).status).toBe('pending');
    expect(() => mock.verifyWebhook({ rawBody: JSON.stringify({}), signatureHeader: '' })).toThrow(/providerRef/);
    expect(
      mock.verifyWebhook({
        rawBody: JSON.stringify({ providerRef: 'mock_pi_1', status: 'failed', failureCode: 'card_declined' }),
        signatureHeader: '',
      }).failureCode,
    ).toBe('card_declined');

    const manual2 = new ManualPaymentProvider();
    expect((await manual2.fetchStatus('man_1')).status).toBe('pending');
    expect((await manual2.refund({ providerRef: 'man_1', amountMinor: 100, reason: 'r' })).status).toBe('succeeded');
    expect(
      (
        await manual2.createIntent({
          paymentId: 'p1',
          billId: 'b1',
          venueId: 'v1',
          amountMinor: 100,
          tipMinor: 0,
          currency: 'INR',
          method: 'bank_transfer',
          idempotencyKey: 'k2',
        })
      ).status,
    ).toBe('awaiting_transfer');

    const stripeWebhookKey = `whsec_${randomBytes(16).toString('hex')}`;
    const stripe2 = new StripePaymentProvider('sk_test', stripeWebhookKey, 300);
    const ts2 = 1_764_320_000;
    for (const [evType, expectedSt] of [
      ['charge.refunded', 'refunded'],
      ['payment_intent.payment_failed', 'failed'],
    ] as const) {
      const rb = JSON.stringify({ id: 'evt_2', type: evType, data: { object: { id: 'pi_2', last_payment_error: { code: 'expired' } } } });
      const s2 = createHmac('sha256', stripeWebhookKey).update(`${ts2}.${rb}`, 'utf8').digest('hex');
      expect(stripe2.verifyWebhook({ rawBody: rb, signatureHeader: `t=${ts2},v1=${s2}`, nowEpochSeconds: ts2 }).status).toBe(expectedSt);
    }

    const rzpWebhookKey = `rzp_whsec_${randomBytes(12).toString('hex')}`;
    const rzp2 = new RazorpayPaymentProvider('id', 'sec', rzpWebhookKey);
    for (const [evType, expectedSt] of [
      ['refund.processed', 'refunded'],
      ['payment.failed', 'failed'],
    ] as const) {
      const rb = JSON.stringify({ event: evType, payload: { payment: { entity: { id: 'pay_2', order_id: 'ord_2', error_code: 'BAD' } } } });
      const s2 = createHmac('sha256', rzpWebhookKey).update(rb, 'utf8').digest('hex');
      expect(rzp2.verifyWebhook({ rawBody: rb, signatureHeader: s2 }).status).toBe(expectedSt);
    }
  });

  it('matches Stripe & Razorpay HTTP contract shapes (minor units, currency, idempotency, metadata) and remaining branches', async () => {
    const originalFetch = globalThis.fetch;
    try {
      const capturedCalls: Array<{ url: string; init: RequestInit }> = [];
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        capturedCalls.push({ url, init: init ?? {} });
        if (url.includes('/v1/payment_intents/')) {
          return new Response(JSON.stringify({ status: 'processing' }), { status: 200 });
        }
        if (url.endsWith('/v1/payment_intents')) {
          return new Response(JSON.stringify({ id: 'pi_contract_1' }), { status: 200 });
        }
        if (url.endsWith('/v1/refunds')) {
          return new Response(JSON.stringify({ status: 'pending' }), { status: 200 });
        }
        if (url.includes('/v1/orders/')) {
          return new Response(JSON.stringify({ status: 'created' }), { status: 200 });
        }
        if (url.endsWith('/v1/orders')) {
          return new Response(JSON.stringify({ id: 'order_contract_1' }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch;

      // Stripe PaymentIntent contract:
      // Docs: https://docs.stripe.com/api/payment_intents/create
      // Docs: https://docs.stripe.com/api/idempotent_requests
      const contractStripeWhKey = `whsec_${randomBytes(12).toString('hex')}`;
      const stripe = new StripePaymentProvider('sk_test_contract', contractStripeWhKey, 300);
      const sRes = await stripe.createIntent({
        paymentId: 'pay_101',
        billId: 'bill_202',
        venueId: 'venue_303',
        amountMinor: 12550,
        tipMinor: 1000,
        currency: 'USD',
        method: 'card',
        idempotencyKey: 'idem-stripe-contract-1',
      });
      expect(sRes.clientSecret).toBeUndefined();
      const sCall = capturedCalls[0];
      expect(sCall?.url).toBe('https://api.stripe.com/v1/payment_intents');
      expect((sCall?.init.headers as Record<string, string>)['idempotency-key']).toBe('idem-stripe-contract-1');
      expect((sCall?.init.headers as Record<string, string>).authorization).toBe('Bearer sk_test_contract');
      const sForm = new URLSearchParams(typeof sCall?.init.body === 'string' ? sCall.init.body : '');
      expect(sForm.get('amount')).toBe('13550'); // minor-unit total (12550 + 1000)
      expect(sForm.get('currency')).toBe('usd'); // ISO lowercase per Stripe spec
      expect(sForm.get('metadata[payment_id]')).toBe('pay_101');
      expect(sForm.get('metadata[bill_id]')).toBe('bill_202');
      expect(sForm.get('metadata[venue_id]')).toBe('venue_303');

      expect((await stripe.fetchStatus('pi_contract_1')).status).toBe('pending');
      const sRefund = await stripe.refund({ providerRef: 'pi_contract_1', amountMinor: 500, reason: 'partial' });
      expect(sRefund.refundRef.startsWith('stripe_re_')).toBe(true);
      expect(sRefund.status).toBe('pending');

      // Razorpay Order contract:
      // Docs: https://razorpay.com/docs/api/orders/create/
      // Docs: https://razorpay.com/docs/webhooks/validate-test/
      const contractRzpWhKey = `rzp_whsec_${randomBytes(10).toString('hex')}`;
      const rzp = new RazorpayPaymentProvider('rzp_key', 'rzp_sec', contractRzpWhKey);
      await rzp.createIntent({
        paymentId: 'pay_401',
        billId: 'bill_502',
        venueId: 'venue_603',
        amountMinor: 50000,
        tipMinor: 2500,
        currency: 'inr',
        method: 'upi',
        idempotencyKey: 'idem-rzp-contract-1',
      });
      const rCall = capturedCalls.find((c) => c.url.endsWith('/v1/orders'));
      const rBody = JSON.parse(typeof rCall?.init.body === 'string' ? rCall.init.body : '{}') as Record<string, unknown>;
      expect(rBody.amount).toBe(52500); // paise (minor unit)
      expect(rBody.currency).toBe('INR'); // ISO uppercase per Razorpay Orders API
      expect(rBody.receipt).toBe('pay_401');
      expect(rBody.notes).toEqual({
        payment_id: 'pay_401',
        bill_id: 'bill_502',
        venue_id: 'venue_603',
      });

      expect((await rzp.fetchStatus('order_contract_1')).status).toBe('pending');
      const rRefund = await rzp.refund({ providerRef: 'pay_rzp_1', amountMinor: 1000, reason: 'adj' });
      expect(rRefund.refundRef.startsWith('rzp_re_')).toBe(true);

      // HTTP failure fallback message branches (no error.message / no error.description)
      globalThis.fetch = (async () => new Response(JSON.stringify({}), { status: 500 })) as typeof fetch;
      await expect(
        stripe.createIntent({
          paymentId: 'p',
          billId: 'b',
          venueId: 'v',
          amountMinor: 100,
          tipMinor: 0,
          currency: 'INR',
          method: 'card',
          idempotencyKey: 'k',
        }),
      ).rejects.toThrow(/Stripe PaymentIntent creation failed/);
      await expect(
        rzp.createIntent({
          paymentId: 'p',
          billId: 'b',
          venueId: 'v',
          amountMinor: 100,
          tipMinor: 0,
          currency: 'INR',
          method: 'upi',
          idempotencyKey: 'k',
        }),
      ).rejects.toThrow(/Razorpay order creation failed/);

      // Buffer rawBody, malformed signature segments, and empty-length timingSafeEqual branch
      const bufBody = Buffer.from(JSON.stringify({ type: 'payment_intent.succeeded', data: { object: {} } }), 'utf8');
      const ts = 1_764_320_000;
      const bufSig = createHmac('sha256', contractStripeWhKey).update(`${ts}.${bufBody.toString('utf8')}`, 'utf8').digest('hex');
      const verifiedStripeBuf = stripe.verifyWebhook({
        rawBody: bufBody,
        signatureHeader: `badpart,t=${ts},v1=${bufSig}`,
        nowEpochSeconds: ts,
      });
      expect(verifiedStripeBuf.providerRef).toBe('');
      expect(() => stripe.verifyWebhook({ rawBody: bufBody, signatureHeader: 't=1,v1=', nowEpochSeconds: 1 })).toThrow(
        /Invalid Stripe/,
      );

      const rzpBuf = Buffer.from(JSON.stringify({ event: 'order.paid', payload: { payment: { entity: { id: 'pay_only' } } } }), 'utf8');
      const rzpSig = createHmac('sha256', contractRzpWhKey).update(rzpBuf.toString('utf8'), 'utf8').digest('hex');
      expect(rzp.verifyWebhook({ rawBody: rzpBuf, signatureHeader: rzpSig }).providerRef).toBe('pay_only');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
