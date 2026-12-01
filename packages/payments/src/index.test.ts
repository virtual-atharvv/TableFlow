import { createHmac, randomBytes } from 'node:crypto';
import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import {
  createPaymentProviderRegistry,
  ManualPaymentProvider,
  type MockPaymentProvider,
  type RazorpayClientLike,
  RazorpayPaymentProvider,
  StripePaymentProvider,
} from './index.js';

function signRazorpayTestPayload(rawBody: string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

describe('PaymentProviders & Official SDK Webhook Verification', () => {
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
    const manTransfer = await manual.createIntent({
      paymentId: 'p2',
      billId: 'b1',
      venueId: 'v1',
      amountMinor: 100,
      tipMinor: 0,
      currency: 'INR',
      method: 'bank_transfer',
      idempotencyKey: 'k2',
    });
    expect(manTransfer.status).toBe('awaiting_transfer');
    expect(manTransfer.providerRef.startsWith('TF-')).toBe(true);
    expect(() => manual.verifyWebhook()).toThrow();
  });

  it('verifies Stripe webhooks via official stripe.webhooks.constructEvent and rejects forgeries/expired timestamps', () => {
    const whSecret = `whsec_${randomBytes(16).toString('hex')}`;
    const stripe = new StripePaymentProvider('', whSecret, 300);
    const rawBody = JSON.stringify({
      id: 'evt_stripe_1',
      object: 'event',
      type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_123', object: 'payment_intent' } },
    });
    const ts = 1_764_320_000;
    const header = Stripe.webhooks.generateTestHeaderString({
      payload: rawBody,
      secret: whSecret,
      timestamp: ts,
    });

    const verified = stripe.verifyWebhook({
      rawBody,
      signatureHeader: header,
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
        signatureHeader: header,
        nowEpochSeconds: ts + 500,
      }),
    ).toThrow(/Timestamp outside the tolerance/);
  });

  it('verifies Razorpay X-Razorpay-Signature via Razorpay.validateWebhookSignature cleanly', () => {
    const whSecret = `rzp_whsec_${randomBytes(12).toString('hex')}`;
    const rzp = new RazorpayPaymentProvider('', '', whSecret);
    const rawBody = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_1', order_id: 'order_99' } } },
    });
    const sig = signRazorpayTestPayload(rawBody, whSecret);

    const verified = rzp.verifyWebhook({ rawBody, signatureHeader: sig });
    expect(verified.status).toBe('captured');
    expect(verified.providerRef).toBe('order_99');

    expect(() => rzp.verifyWebhook({ rawBody, signatureHeader: 'bad-sig' })).toThrow(
      /Invalid Razorpay webhook signature/,
    );
  });

  it('handles missing credentials, official Stripe/Razorpay SDK calls, and canceled/disputed webhook variants', async () => {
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
      const capturedCalls: Array<{ url: string; init: RequestInit }> = [];
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        capturedCalls.push({ url, init: init ?? {} });
        if (url.includes('/v1/payment_intents/')) {
          if (url.endsWith('pi_rc')) {
            return new Response(JSON.stringify({ id: 'pi_rc', object: 'payment_intent', status: 'requires_capture' }), { status: 200 });
          }
          if (url.endsWith('pi_can')) {
            return new Response(JSON.stringify({ id: 'pi_can', object: 'payment_intent', status: 'canceled' }), { status: 200 });
          }
          return new Response(JSON.stringify({ id: 'pi_99', object: 'payment_intent', status: 'succeeded' }), { status: 200 });
        }
        if (url.endsWith('/v1/payment_intents')) {
          return new Response(JSON.stringify({ id: 'pi_99', object: 'payment_intent', client_secret: 'cs_99', status: 'requires_payment_method' }), { status: 200 });
        }
        if (url.endsWith('/v1/refunds')) {
          return new Response(JSON.stringify({ id: 're_99', object: 'refund', status: 'succeeded' }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { message: 'Unexpected call' } }), { status: 400 });
      }) as typeof fetch;

      const stripeWhKey = `whsec_${randomBytes(12).toString('hex')}`;
      const stripe = new StripePaymentProvider('sk_test_contract', stripeWhKey, 300);
      const sIntent = await stripe.createIntent({
        paymentId: 'pay_101',
        billId: 'bill_202',
        venueId: 'venue_303',
        amountMinor: 12550,
        tipMinor: 1000,
        currency: 'USD',
        method: 'card',
        idempotencyKey: 'idem-stripe-contract-1',
      });
      expect(sIntent.providerRef).toBe('pi_99');
      expect(sIntent.clientSecret).toBe('cs_99');

      const sCall = capturedCalls[0];
      expect(sCall?.url).toBe('https://api.stripe.com/v1/payment_intents');
      const sHeaders = new Headers(sCall?.init.headers);
      expect(sHeaders.get('idempotency-key')).toBe('idem-stripe-contract-1');
      expect(sHeaders.get('authorization')).toBe('Bearer sk_test_contract');
      const sForm = new URLSearchParams(typeof sCall?.init.body === 'string' ? sCall.init.body : '');
      expect(sForm.get('amount')).toBe('13550');
      expect(sForm.get('currency')).toBe('usd');
      expect(sForm.get('automatic_payment_methods[enabled]')).toBe('true');
      expect(sForm.get('metadata[payment_id]')).toBe('pay_101');
      expect(sForm.get('metadata[bill_id]')).toBe('bill_202');
      expect(sForm.get('metadata[venue_id]')).toBe('venue_303');

      expect((await stripe.fetchStatus('pi_99')).status).toBe('captured');
      expect((await stripe.fetchStatus('pi_rc')).status).toBe('authorized');
      expect((await stripe.fetchStatus('pi_can')).status).toBe('expired');
      const sRefund = await stripe.refund({ providerRef: 'pi_99', amountMinor: 500, reason: 'partial' });
      expect(sRefund).toEqual({ refundRef: 're_99', status: 'succeeded' });

      const ts = 1_764_320_000;
      for (const [evType, obj, expectedStatus, expectedRef] of [
        ['charge.refunded', { id: 'ch_1', payment_intent: 'pi_2' }, 'refunded', 'pi_2'],
        ['payment_intent.payment_failed', { id: 'pi_2', last_payment_error: { code: 'expired' } }, 'failed', 'pi_2'],
        ['payment_intent.canceled', { id: 'pi_3' }, 'canceled', 'pi_3'],
        ['charge.dispute.created', { id: 'dp_1', payment_intent: 'pi_4', charge: 'ch_4' }, 'disputed', 'pi_4'],
      ] as const) {
        const rb = JSON.stringify({ id: `evt_${evType}`, object: 'event', type: evType, data: { object: obj } });
        const sig = Stripe.webhooks.generateTestHeaderString({
          payload: rb,
          secret: stripeWhKey,
          timestamp: ts,
        });
        const verified = stripe.verifyWebhook({
          rawBody: rb,
          signatureHeader: sig,
          nowEpochSeconds: ts,
        });
        expect(verified.status).toBe(expectedStatus);
        expect(verified.providerRef).toBe(expectedRef);
      }

      // Razorpay SDK integration contract via injected RazorpayClientLike
      const rzpCalls: Array<{ op: string; payload: unknown }> = [];
      const mockRzpClient: RazorpayClientLike = {
        orders: {
          async create(params) {
            rzpCalls.push({ op: 'orders.create', payload: params });
            return { id: 'order_contract_1' };
          },
          async fetch(orderId) {
            rzpCalls.push({ op: 'orders.fetch', payload: orderId });
            return { status: orderId === 'order_paid' ? 'paid' : 'created' };
          },
        },
        payments: {
          async refund(paymentId, params) {
            rzpCalls.push({ op: 'payments.refund', payload: { paymentId, params } });
            return { id: 'rfnd_contract_1', status: 'processed' };
          },
        },
      };

      const rzpWhKey = `rzp_whsec_${randomBytes(10).toString('hex')}`;
      const rzp = new RazorpayPaymentProvider('rzp_key', 'rzp_sec', rzpWhKey, mockRzpClient);
      const rIntent = await rzp.createIntent({
        paymentId: 'pay_401',
        billId: 'bill_502',
        venueId: 'venue_603',
        amountMinor: 50000,
        tipMinor: 2500,
        currency: 'inr',
        method: 'upi',
        idempotencyKey: 'idem-rzp-contract-1',
      });
      expect(rIntent).toEqual({ provider: 'razorpay', providerRef: 'order_contract_1', status: 'pending' });
      expect(rzpCalls[0]).toEqual({
        op: 'orders.create',
        payload: {
          amount: 52500,
          currency: 'INR',
          receipt: 'pay_401',
          notes: { payment_id: 'pay_401', bill_id: 'bill_502', venue_id: 'venue_603' },
        },
      });
      expect((await rzp.fetchStatus('order_paid')).status).toBe('captured');
      expect((await rzp.fetchStatus('order_created')).status).toBe('pending');
      expect(await rzp.refund({ providerRef: 'pay_rzp_1', amountMinor: 1000, reason: 'adj' })).toEqual({
        refundRef: 'rfnd_contract_1',
        status: 'succeeded',
      });

      for (const [evType, payload, expectedStatus, expectedRef] of [
        ['refund.processed', { payment: { entity: { id: 'pay_2', order_id: 'ord_2' } } }, 'refunded', 'ord_2'],
        ['payment.failed', { payment: { entity: { id: 'pay_2', order_id: 'ord_2', error_code: 'BAD' } } }, 'failed', 'ord_2'],
        ['payment.dispute.created', { dispute: { entity: { payment_id: 'pay_5', order_id: 'ord_5' } } }, 'disputed', 'ord_5'],
        ['order.paid', { payment: { entity: { id: 'pay_only' } } }, 'captured', 'pay_only'],
      ] as const) {
        const rb = Buffer.from(JSON.stringify({ event: evType, payload }), 'utf8');
        const sig = signRazorpayTestPayload(rb.toString('utf8'), rzpWhKey);
        const verified = rzp.verifyWebhook({ rawBody: rb, signatureHeader: sig });
        expect(verified.status).toBe(expectedStatus);
        expect(verified.providerRef).toBe(expectedRef);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }

    const mock = createPaymentProviderRegistry({ defaultProvider: 'mock' }).get('mock') as MockPaymentProvider;
    mock.setMockStatus('mock_pi_x', 'failed');
    expect((await mock.fetchStatus('mock_pi_x')).status).toBe('failed');
    expect((await mock.fetchStatus('mock_pi_unknown')).status).toBe('pending');
    expect(() => mock.verifyWebhook({ rawBody: JSON.stringify({}), signatureHeader: '' })).toThrow(/providerRef/);
  });
});
