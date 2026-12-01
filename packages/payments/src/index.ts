import Stripe from 'stripe';
import Razorpay from 'razorpay';
import { AppError, ErrorCode, uuidv7 } from '@tableflow/shared';

export { Stripe, Razorpay };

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

export type VerifiedWebhookStatus = 'captured' | 'failed' | 'refunded' | 'canceled' | 'disputed';

export interface VerifiedWebhookEvent {
  readonly eventId: string;
  readonly type: string;
  readonly providerRef: string;
  readonly status: VerifiedWebhookStatus;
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
      status?: VerifiedWebhookStatus;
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
    const ref =
      input.method === 'bank_transfer'
        ? `TF-${uuidv7().replace(/-/g, '').slice(-8).toUpperCase()}`
        : `manual_${uuidv7()}`;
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
  private readonly stripeClient: Stripe | null;

  constructor(
    private readonly secretKey: string,
    private readonly webhookSecret = '',
    private readonly toleranceSeconds = 300,
    clientOverride?: Stripe,
  ) {
    if (clientOverride !== undefined) {
      this.stripeClient = clientOverride;
    } else if (secretKey.length > 0) {
      this.stripeClient = new Stripe(secretKey, {
        httpClient: Stripe.createFetchHttpClient(),
        maxNetworkRetries: 0,
      });
    } else {
      this.stripeClient = null;
    }
  }

  private getClient(): Stripe {
    if (this.stripeClient === null || this.secretKey.length === 0) {
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 503,
        message: 'Stripe secret key is not configured',
      });
    }
    return this.stripeClient;
  }

  async createIntent(input: CreateIntentInput): Promise<CreateIntentResult> {
    const client = this.getClient();
    const totalMinor = input.amountMinor + input.tipMinor;
    try {
      const pi = await client.paymentIntents.create(
        {
          amount: totalMinor,
          currency: input.currency.toLowerCase(),
          automatic_payment_methods: { enabled: true },
          metadata: {
            payment_id: input.paymentId,
            bill_id: input.billId,
            venue_id: input.venueId,
          },
        },
        { idempotencyKey: input.idempotencyKey },
      );
      return {
        provider: 'stripe',
        providerRef: pi.id,
        status: 'pending',
        ...(typeof pi.client_secret === 'string' && pi.client_secret.length > 0
          ? { clientSecret: pi.client_secret }
          : {}),
      };
    } catch (err) {
      const message = err instanceof Error && err.message.length > 0 ? err.message : 'Stripe PaymentIntent creation failed';
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 502,
        message,
      });
    }
  }

  async fetchStatus(providerRef: string): Promise<ProviderStatusResult> {
    const client = this.getClient();
    const pi = await client.paymentIntents.retrieve(providerRef);
    const mapped: ProviderStatusResult['status'] =
      pi.status === 'succeeded'
        ? 'captured'
        : pi.status === 'requires_capture'
          ? 'authorized'
          : pi.status === 'canceled'
            ? 'expired'
            : 'pending';
    return { providerRef, status: mapped };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    const client = this.getClient();
    const refund = await client.refunds.create({
      payment_intent: input.providerRef,
      amount: input.amountMinor,
      metadata: { reason: input.reason },
    });
    return {
      refundRef: refund.id,
      status: refund.status === 'succeeded' ? 'succeeded' : 'pending',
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

    let event: Stripe.Event;
    try {
      event = Stripe.webhooks.constructEvent(
        input.rawBody,
        input.signatureHeader,
        this.webhookSecret,
        this.toleranceSeconds,
        undefined,
        input.nowEpochSeconds !== undefined ? input.nowEpochSeconds * 1000 : undefined,
      );
    } catch (err) {
      throw new AppError({
        code: ErrorCode.AUTH_UNAUTHORIZED,
        httpStatus: 401,
        message: err instanceof Error ? `Invalid Stripe webhook signature: ${err.message}` : 'Invalid Stripe webhook signature',
      });
    }

    const obj = event.data.object as unknown as Record<string, unknown>;
    const extractRef = (): string => {
      if (event.type === 'charge.refunded' || event.type === 'charge.dispute.created') {
        const piField = obj['payment_intent'];
        if (typeof piField === 'string' && piField.length > 0) {
          return piField;
        }
        if (typeof piField === 'object' && piField !== null && 'id' in piField && typeof (piField as { id?: unknown }).id === 'string') {
          return (piField as { id: string }).id;
        }
        const chargeField = obj['charge'];
        if (typeof chargeField === 'string' && chargeField.length > 0) {
          return chargeField;
        }
      }
      return typeof obj['id'] === 'string' ? obj['id'] : '';
    };

    const status: VerifiedWebhookStatus =
      event.type === 'payment_intent.succeeded'
        ? 'captured'
        : event.type === 'charge.refunded'
          ? 'refunded'
          : event.type === 'payment_intent.canceled'
            ? 'canceled'
            : event.type === 'charge.dispute.created'
              ? 'disputed'
              : 'failed';

    const lastPaymentError = obj['last_payment_error'] as { code?: unknown } | undefined;
    const failCode =
      typeof lastPaymentError?.code === 'string'
        ? lastPaymentError.code
        : event.type === 'charge.dispute.created'
          ? 'dispute_created'
          : event.type === 'payment_intent.canceled'
            ? 'canceled'
            : undefined;

    return {
      eventId: event.id.length > 0 ? event.id : uuidv7(),
      type: event.type,
      providerRef: extractRef(),
      status,
      ...(failCode !== undefined ? { failureCode: failCode } : {}),
      payload: event as unknown as Record<string, unknown>,
    };
  }
}

export interface RazorpayClientLike {
  readonly orders: {
    create(params: {
      amount: number;
      currency: string;
      receipt: string;
      notes: Record<string, string>;
    }): Promise<{ id: string }>;
    fetch(orderId: string): Promise<{ status?: string }>;
  };
  readonly payments: {
    refund(paymentId: string, params: { amount: number; notes?: Record<string, string> }): Promise<{ id?: string; status?: string }>;
  };
}

export class RazorpayPaymentProvider implements PaymentProvider {
  readonly name: PaymentProviderName = 'razorpay';
  private readonly razorpayClient: RazorpayClientLike | null;

  constructor(
    private readonly keyId: string,
    private readonly keySecret: string,
    private readonly webhookSecret = '',
    clientOverride?: RazorpayClientLike,
  ) {
    if (clientOverride !== undefined) {
      this.razorpayClient = clientOverride;
    } else if (keyId.length > 0 && keySecret.length > 0) {
      this.razorpayClient = new Razorpay({
        key_id: keyId,
        key_secret: keySecret,
      }) as unknown as RazorpayClientLike;
    } else {
      this.razorpayClient = null;
    }
  }

  private getClient(): RazorpayClientLike {
    if (this.razorpayClient === null || this.keyId.length === 0 || this.keySecret.length === 0) {
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 503,
        message: 'Razorpay credentials are not configured',
      });
    }
    return this.razorpayClient;
  }

  async createIntent(input: CreateIntentInput): Promise<CreateIntentResult> {
    const client = this.getClient();
    try {
      const order = await client.orders.create({
        amount: input.amountMinor + input.tipMinor,
        currency: input.currency.toUpperCase(),
        receipt: input.paymentId.slice(0, 40),
        notes: {
          payment_id: input.paymentId,
          bill_id: input.billId,
          venue_id: input.venueId,
        },
      });
      return {
        provider: 'razorpay',
        providerRef: order.id,
        status: 'pending',
      };
    } catch (err) {
      const message =
        err instanceof Error && err.message.length > 0
          ? err.message
          : typeof err === 'object' &&
              err !== null &&
              'error' in err &&
              typeof (err as { error?: { description?: unknown } }).error?.description === 'string'
            ? (err as { error: { description: string } }).error.description
            : 'Razorpay order creation failed';
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 502,
        message,
      });
    }
  }

  async fetchStatus(providerRef: string): Promise<ProviderStatusResult> {
    const client = this.getClient();
    const order = await client.orders.fetch(providerRef);
    return {
      providerRef,
      status: order.status === 'paid' ? 'captured' : 'pending',
    };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    const client = this.getClient();
    const res = await client.payments.refund(input.providerRef, {
      amount: input.amountMinor,
      notes: { reason: input.reason },
    });
    return {
      refundRef: res.id ?? `rzp_re_${uuidv7()}`,
      status: res.status === 'processed' || res.status === undefined ? 'succeeded' : 'pending',
    };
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
    let valid = false;
    try {
      valid = Razorpay.validateWebhookSignature(raw, input.signatureHeader.trim(), this.webhookSecret);
    } catch {
      valid = false;
    }
    if (!valid) {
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
        order?: {
          entity?: { id?: string };
        };
        dispute?: {
          entity?: { payment_id?: string; order_id?: string };
        };
      };
    };
    const eventType = parsed.event ?? '';
    const entity = parsed.payload?.payment?.entity;
    const dispute = parsed.payload?.dispute?.entity;
    const order = parsed.payload?.order?.entity;
    const status: VerifiedWebhookStatus =
      eventType === 'payment.captured' || eventType === 'order.paid'
        ? 'captured'
        : eventType === 'refund.processed'
          ? 'refunded'
          : eventType === 'payment.dispute.created'
            ? 'disputed'
            : 'failed';
    const failCode =
      entity?.error_code ?? (eventType === 'payment.dispute.created' ? 'dispute_created' : undefined);
    const providerRef = entity?.order_id ?? entity?.id ?? dispute?.order_id ?? dispute?.payment_id ?? order?.id ?? '';
    return {
      eventId: `${eventType}_${providerRef.length > 0 ? providerRef : uuidv7()}`,
      type: eventType,
      providerRef,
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
