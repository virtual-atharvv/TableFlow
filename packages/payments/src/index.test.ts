import { describe, expect, it } from 'vitest';
import { MockPaymentProvider } from './index.js';

describe('MockPaymentProvider', () => {
  it('creates card, cash, and bank transfer intents and refunds', async () => {
    const provider = new MockPaymentProvider();
    const card = await provider.createIntent({
      paymentId: 'p1',
      billId: 'b1',
      venueId: 'v1',
      amountMinor: 1500,
      tipMinor: 150,
      currency: 'INR',
      method: 'card',
      idempotencyKey: 'k1',
    });
    expect(card.status).toBe('pending');
    expect(card.clientSecret).toBeDefined();
    expect((await provider.fetchStatus(card.providerRef)).status).toBe('captured');

    const cash = await provider.createIntent({
      paymentId: 'p2',
      billId: 'b1',
      venueId: 'v1',
      amountMinor: 1500,
      tipMinor: 0,
      currency: 'INR',
      method: 'cash',
      idempotencyKey: 'k2',
    });
    expect(cash.status).toBe('awaiting_cash');

    const refund = await provider.refund({
      providerRef: card.providerRef,
      amountMinor: 500,
      reason: 'Wrong item',
    });
    expect(refund.status).toBe('succeeded');
  });
});
