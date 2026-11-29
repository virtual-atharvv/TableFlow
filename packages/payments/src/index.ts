import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError, ErrorCode, uuidv7 } from '@tableflow/shared';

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
  readonly nowEpochSeconds?: number | undefined;
}

export interface VerifiedWebhookEvent {
  readonly eventId: string;
  readonly type: string;
  readonly providerRef: string;
  readonly status: 'captured' | 'failed' | 'refunded';
  readonly failureCode?: string | undefined;
  readonly payload: Record<string, unknown>;
}

export interface PaymentProvider {
  readonly name: PaymentProviderName;
  createIntent(input: CreateIntentInput): Promise<CreateIntentResult>;
  fetchStatus(providerRef: string): Promise<ProviderStatusResult>;
  refund(input: RefundInput): Promise<RefundResult>;
  verifyWebhook(input: WebhookVerifyInput): VerifiedWebhookEvent;
}

function safeEqualHex(aHex: string, bHex: string): boolean {
  if (aHex.length === 0 || aHex.length !== bHex.length) {
    return false;
  }
  const a = Buffer.from(aHex, 'utf8');
  const b = Buffer.from(bHex, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export class MockPaymentProvider implements PaymentProvider {
  readonly name: PaymentProviderName = 'mock';
  private readonly statuses = new Map<string, ProviderStatusResult>();

  setMockStatus(providerRef: string, status: ProviderStatusResult['status']): void {
    this.statuses.set(providerRef, { providerRef, status });
  }

  async createIntent(input: CreateIntentInput): Promise<CreateIntentResult> {
    const providerRef = `mock_pi_${uuidv7()}`;
    if (input.method === 'cash') {
      this.statuses.set(providerRef, { providerRef, status: 'pending' });
      return { provider: 'mock', providerRef, status: 'awaiting_cash' };
    }
    if (input.method === 'bank_transfer') {
      this.statuses.set(providerRef, { providerRef, status: 'pending' });
      return { provider: 'mock', providerRef, status: 'awaiting_transfer' };
    }
    this.statuses.set(providerRef, { providerRef, status: 'captured' });
    return {
      provider: 'mock',
      providerRef,
      status: 'pending',
      clientSecret: `mock_secret_${providerRef}`,
    };
  }

  async fetchStatus(providerRef: string): Promise<ProviderStatusResult> {
    return this.statuses.get(providerRef) ?? { providerRef, status: 'pending' };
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
      failureCode?: string;
    };
    if (parsed.providerRef === undefined || parsed.providerRef.length === 0) {
      throw new AppError({
        code: ErrorCode.VALIDATION_ERROR,
        httpStatus: 400,
        message: 'Mock webhook requires providerRef',
      });
    }
    return {
      eventId: parsed.eventId ?? uuidv7(),
      type: parsed.type ?? 'payment.captured',
      providerRef: parsed.providerRef,
      status: parsed.status ?? 'captured',
      ...(parsed.failureCode !== undefined ? { failureCode: parsed.failureCode } : {}),
      payload: parsed,
    };
  }
}

export class ManualPaymentProvider implements PaymentProvider {
  readonly name: PaymentProviderName = 'manual';

  async createIntent(input: CreateIntentInput): Promise<CreateIntentResult> {
    const ref = `manual_${uuidv7()}`;
    return {
      provider: 'manual',
      providerRef: ref,
      status: input.method === 'bank_transfer' ? 'awaiting_transfer' : 'awaiting_cash',
    };
  }

  async fetchStatus(providerRef: string): Promise<ProviderStatusResult> {
    return { providerRef, status: 'pending' };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    return { refundRef: `manual_re_${uuidv7()}_${input.providerRef.slice(-4)}`, status: 'succeeded' };
  }

  verifyWebhook(): VerifiedWebhookEvent {
    throw new AppError({
      code: ErrorCode.VALIDATION_ERROR,
      httpStatus: 400,
      message: 'Manual cash/transfer provider does not accept external webhooks',
    });
  }
}

export class StripePaymentProvider implements PaymentProvider {
  readonly name: PaymentProviderName = 'stripe';

  constructor(
    private readonly secretKey: string,
    private readonly webhookSecret = '',
    private readonly toleranceSeconds = 300,
  ) {}

  async createIntent(input: CreateIntentInput): Promise<CreateIntentResult> {
    if (this.secretKey.length === 0) {
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 503,
        message: 'Stripe secret key is not configured',
      });
    }
    const totalMinor = input.amountMinor + input.tipMinor;
    const body = new URLSearchParams({
      amount: String(totalMinor),
      currency: input.currency.toLowerCase(),
      'metadata[payment_id]': input.paymentId,
      'metadata[bill_id]': input.billId,
      'metadata[venue_id]': input.venueId,
    });
    const res = await fetch('https://api.stripe.com/v1/payment_intents', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.secretKey}`,
        'content-type': 'application/x-www-form-urlencoded',
        'idempotency-key': input.idempotencyKey,
      },
      body: body.toString(),
    });
    const json = (await res.json()) as { id?: string; client_secret?: string; error?: { message?: string } };
    if (!res.ok || json.id === undefined) {
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 502,
        message: json.error?.message ?? 'Stripe PaymentIntent creation failed',
      });
    }
    return {
      provider: 'stripe',
      providerRef: json.id,
      status: 'pending',
      ...(json.client_secret !== undefined ? { clientSecret: json.client_secret } : {}),
    };
  }

  async fetchStatus(providerRef: string): Promise<ProviderStatusResult> {
    if (this.secretKey.length === 0) {
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 503,
        message: 'Stripe secret key is not configured',
      });
    }
    const res = await fetch(`https://api.stripe.com/v1/payment_intents/${encodeURIComponent(providerRef)}`, {
      headers: { authorization: `Bearer ${this.secretKey}` },
    });
    const json = (await res.json()) as { status?: string };
    const mapped =
      json.status === 'succeeded'
        ? 'captured'
        : json.status === 'requires_capture'
          ? 'authorized'
          : json.status === 'canceled'
            ? 'expired'
            : 'pending';
    return { providerRef, status: mapped };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    if (this.secretKey.length === 0) {
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 503,
        message: 'Stripe secret key is not configured',
      });
    }
    const body = new URLSearchParams({
      payment_intent: input.providerRef,
      amount: String(input.amountMinor),
    });
    const res = await fetch('https://api.stripe.com/v1/refunds', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.secretKey}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    const json = (await res.json()) as { id?: string; status?: string };
    return {
      refundRef: json.id ?? `stripe_re_${uuidv7()}`,
      status: json.status === 'succeeded' ? 'succeeded' : 'pending',
    };
  }

  verifyWebhook(input: WebhookVerifyInput): VerifiedWebhookEvent {
    if (this.webhookSecret.length === 0) {
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 503,
        message: 'Stripe webhook secret is not configured',
      });
    }
    const raw = typeof input.rawBody === 'string' ? input.rawBody : input.rawBody.toString('utf8');
    const parts = Object.fromEntries(
      input.signatureHeader.split(',').map((kv) => {
        const idx = kv.indexOf('=');
        return idx > 0 ? [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()] : ['', ''];
      }),
    );
    const ts = Number(parts['t'] ?? '0');
    const v1 = parts['v1'] ?? '';
    const nowSec = input.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
    if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > this.toleranceSeconds) {
      throw new AppError({
        code: ErrorCode.AUTH_UNAUTHORIZED,
        httpStatus: 401,
        message: 'Stripe webhook timestamp out of tolerance window',
      });
    }
    const expectedSig = createHmac('sha256', this.webhookSecret).update(`${ts}.${raw}`, 'utf8').digest('hex');
    if (!safeEqualHex(expectedSig, v1)) {
      throw new AppError({
        code: ErrorCode.AUTH_UNAUTHORIZED,
        httpStatus: 401,
        message: 'Invalid Stripe webhook signature',
      });
    }

    const parsed = JSON.parse(raw) as {
      id?: string;
      type?: string;
      data?: { object?: { id?: string; last_payment_error?: { code?: string } } };
    };
    const eventType = parsed.type ?? '';
    const status =
      eventType === 'payment_intent.succeeded'
        ? 'captured'
        : eventType === 'charge.refunded'
          ? 'refunded'
          : 'failed';
    const failCode = parsed.data?.object?.last_payment_error?.code;
    return {
      eventId: parsed.id ?? uuidv7(),
      type: eventType,
      providerRef: parsed.data?.object?.id ?? '',
      status,
      ...(failCode !== undefined ? { failureCode: failCode } : {}),
      payload: parsed as Record<string, unknown>,
    };
  }
}

export class RazorpayPaymentProvider implements PaymentProvider {
  readonly name: PaymentProviderName = 'razorpay';

  constructor(
    private readonly keyId: string,
    private readonly keySecret: string,
    private readonly webhookSecret = '',
  ) {}

  async createIntent(input: CreateIntentInput): Promise<CreateIntentResult> {
    if (this.keyId.length === 0 || this.keySecret.length === 0) {
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 503,
        message: 'Razorpay credentials are not configured',
      });
    }
    const auth = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        authorization: `Basic ${auth}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        amount: input.amountMinor + input.tipMinor,
        currency: input.currency.toUpperCase(),
        receipt: input.paymentId,
        notes: {
          payment_id: input.paymentId,
          bill_id: input.billId,
          venue_id: input.venueId,
        },
      }),
    });
    const json = (await res.json()) as { id?: string; error?: { description?: string } };
    if (!res.ok || json.id === undefined) {
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 502,
        message: json.error?.description ?? 'Razorpay order creation failed',
      });
    }
    return {
      provider: 'razorpay',
      providerRef: json.id,
      status: 'pending',
    };
  }

  async fetchStatus(providerRef: string): Promise<ProviderStatusResult> {
    if (this.keyId.length === 0 || this.keySecret.length === 0) {
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 503,
        message: 'Razorpay credentials are not configured',
      });
    }
    const auth = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
    const res = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(providerRef)}`, {
      headers: { authorization: `Basic ${auth}` },
    });
    const json = (await res.json()) as { status?: string };
    return {
      providerRef,
      status: json.status === 'paid' ? 'captured' : 'pending',
    };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    if (this.keyId.length === 0 || this.keySecret.length === 0) {
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 503,
        message: 'Razorpay credentials are not configured',
      });
    }
    const auth = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
    const res = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(input.providerRef)}/refund`,
      {
        method: 'POST',
        headers: {
          authorization: `Basic ${auth}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ amount: input.amountMinor }),
      },
    );
    const json = (await res.json()) as { id?: string };
    return { refundRef: json.id ?? `rzp_re_${uuidv7()}`, status: 'succeeded' };
  }

  verifyWebhook(input: WebhookVerifyInput): VerifiedWebhookEvent {
    if (this.webhookSecret.length === 0) {
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 503,
        message: 'Razorpay webhook secret is not configured',
      });
    }
    const raw = typeof input.rawBody === 'string' ? input.rawBody : input.rawBody.toString('utf8');
    const expected = createHmac('sha256', this.webhookSecret).update(raw, 'utf8').digest('hex');
    if (!safeEqualHex(expected, input.signatureHeader.trim())) {
      throw new AppError({
        code: ErrorCode.AUTH_UNAUTHORIZED,
        httpStatus: 401,
        message: 'Invalid Razorpay webhook signature',
      });
    }

    const parsed = JSON.parse(raw) as {
      event?: string;
      payload?: {
        payment?: {
          entity?: { id?: string; order_id?: string; error_code?: string };
        };
      };
    };
    const eventType = parsed.event ?? '';
    const entity = parsed.payload?.payment?.entity;
    const status =
      eventType === 'payment.captured' || eventType === 'order.paid'
        ? 'captured'
        : eventType === 'refund.processed'
          ? 'refunded'
          : 'failed';
    const failCode = entity?.error_code;
    return {
      eventId: `${eventType}_${entity?.order_id ?? entity?.id ?? uuidv7()}`,
      type: eventType,
      providerRef: entity?.order_id ?? entity?.id ?? '',
      status,
      ...(failCode !== undefined ? { failureCode: failCode } : {}),
      payload: parsed as Record<string, unknown>,
    };
  }
}

export interface PaymentProviderRegistry {
  readonly defaultProvider: PaymentProviderName;
  get(name: PaymentProviderName): PaymentProvider;
}

export function createPaymentProviderRegistry(config: {
  readonly defaultProvider: 'mock' | 'stripe' | 'razorpay';
  readonly stripeSecretKey?: string | undefined;
  readonly stripeWebhookSecret?: string | undefined;
  readonly razorpayKeyId?: string | undefined;
  readonly razorpayKeySecret?: string | undefined;
  readonly razorpayWebhookSecret?: string | undefined;
}): PaymentProviderRegistry {
  const mock = new MockPaymentProvider();
  const manual = new ManualPaymentProvider();
  const stripe = new StripePaymentProvider(
    config.stripeSecretKey ?? '',
    config.stripeWebhookSecret ?? '',
  );
  const razorpay = new RazorpayPaymentProvider(
    config.razorpayKeyId ?? '',
    config.razorpayKeySecret ?? '',
    config.razorpayWebhookSecret ?? '',
  );
  const map: Readonly<Record<PaymentProviderName, PaymentProvider>> = {
    mock,
    manual,
    stripe,
    razorpay,
  };
  return {
    defaultProvider: config.defaultProvider,
    get(name) {
      return map[name];
    },
  };
}
