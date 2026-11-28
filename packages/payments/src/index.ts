import { NotImplementedError, uuidv7 } from '@tableflow/shared';

export type PaymentMethod = 'card' | 'apple_pay' | 'google_pay' | 'upi' | 'cash' | 'bank_transfer';
export type PaymentProviderName = 'mock' | 'stripe' | 'razorpay' | 'manual';

export interface CreateIntentInput {
  readonly paymentId: string;
  readonly billId: string;
  readonly venueId: string;
  readonly amountMinor: number;
  readonly tipMinor: number;
  readonly currency: string;
  readonly method: PaymentMethod;
  readonly idempotencyKey: string;
}

export interface CreateIntentResult {
  readonly provider: PaymentProviderName;
  readonly providerRef: string;
  readonly status: 'pending' | 'awaiting_cash' | 'awaiting_transfer' | 'captured';
  readonly clientSecret?: string | undefined;
}

export interface ProviderStatusResult {
  readonly providerRef: string;
  readonly status: 'pending' | 'authorized' | 'captured' | 'failed' | 'expired';
}

export interface RefundInput {
  readonly providerRef: string;
  readonly amountMinor: number;
  readonly reason: string;
}

export interface RefundResult {
  readonly refundRef: string;
  readonly status: 'succeeded' | 'pending';
}

export interface WebhookVerifyInput {
  readonly rawBody: string | Buffer;
  readonly signatureHeader: string;
}

export interface VerifiedWebhookEvent {
  readonly eventId: string;
  readonly type: string;
  readonly providerRef: string;
  readonly status: 'captured' | 'failed' | 'refunded';
  readonly payload: Record<string, unknown>;
}

export interface PaymentProvider {
  readonly name: PaymentProviderName;
  createIntent(input: CreateIntentInput): Promise<CreateIntentResult>;
  fetchStatus(providerRef: string): Promise<ProviderStatusResult>;
  refund(input: RefundInput): Promise<RefundResult>;
  verifyWebhook(input: WebhookVerifyInput): VerifiedWebhookEvent;
}

export class MockPaymentProvider implements PaymentProvider {
  readonly name: PaymentProviderName = 'mock';
  private readonly intents = new Map<string, ProviderStatusResult>();

  async createIntent(input: CreateIntentInput): Promise<CreateIntentResult> {
    const providerRef = `mock_pi_${uuidv7()}`;
    if (input.method === 'cash') {
      this.intents.set(providerRef, { providerRef, status: 'pending' });
      return { provider: 'mock', providerRef, status: 'awaiting_cash' };
    }
    if (input.method === 'bank_transfer') {
      this.intents.set(providerRef, { providerRef, status: 'pending' });
      return { provider: 'mock', providerRef, status: 'awaiting_transfer' };
    }
    this.intents.set(providerRef, { providerRef, status: 'captured' });
    return {
      provider: 'mock',
      providerRef,
      status: 'pending',
      clientSecret: `mock_secret_${providerRef}`,
    };
  }

  async fetchStatus(providerRef: string): Promise<ProviderStatusResult> {
    return this.intents.get(providerRef) ?? { providerRef, status: 'pending' };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    return {
      refundRef: `mock_re_${uuidv7()}_${input.providerRef.slice(-6)}`,
      status: 'succeeded',
    };
  }

  verifyWebhook(input: WebhookVerifyInput): VerifiedWebhookEvent {
    const raw = typeof input.rawBody === 'string' ? input.rawBody : input.rawBody.toString('utf8');
    const parsed = JSON.parse(raw) as {
      eventId?: string;
      type?: string;
      providerRef?: string;
      status?: 'captured' | 'failed' | 'refunded';
    };
    return {
      eventId: parsed.eventId ?? uuidv7(),
      type: parsed.type ?? 'payment.captured',
      providerRef: parsed.providerRef ?? 'unknown',
      status: parsed.status ?? 'captured',
      payload: parsed,
    };
  }
}

export class StripePaymentProvider implements PaymentProvider {
  readonly name: PaymentProviderName = 'stripe';
  constructor(private readonly secretKey: string) {}

  async createIntent(): Promise<CreateIntentResult> {
    if (!this.secretKey) {
      throw new NotImplementedError('StripePaymentProvider requires STRIPE_SECRET_KEY (P7)');
    }
    throw new NotImplementedError('StripePaymentProvider full integration is scheduled for P7');
  }

  async fetchStatus(): Promise<ProviderStatusResult> {
    throw new NotImplementedError('StripePaymentProvider full integration is scheduled for P7');
  }

  async refund(): Promise<RefundResult> {
    throw new NotImplementedError('StripePaymentProvider full integration is scheduled for P7');
  }

  verifyWebhook(): VerifiedWebhookEvent {
    throw new NotImplementedError('StripePaymentProvider full integration is scheduled for P7');
  }
}
