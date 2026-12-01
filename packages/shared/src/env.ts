import { z } from 'zod';

const BooleanFlagSchema = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');

export const GuestUrlModeSchema = z.enum(['subdomain', 'path']);
export type GuestUrlMode = z.infer<typeof GuestUrlModeSchema>;

export const BaseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DEPLOY_ENV: z.enum(['local', 'preview', 'staging', 'production']).optional(),
  APP_BASE_DOMAIN: z.string().min(1).default('localhost'),
  GUEST_URL_MODE: GuestUrlModeSchema.default('path'),
  API_PUBLIC_URL: z.url().default('http://localhost:4000'),
  GUEST_PUBLIC_URL: z.url().default('http://localhost:3000'),
  CONSOLE_PUBLIC_URL: z.url().default('http://localhost:5173'),
  CORS_ALLOWED_ORIGINS: z.string().optional(),
  COOKIE_DOMAIN: z.string().min(1).optional(),
  TRUST_PROXY: z.string().min(1).default('loopback'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

const ApiEnvBaseSchema = BaseEnvSchema.extend({
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  API_HOST: z.string().min(1).default('0.0.0.0'),
  DATABASE_URL: z.string().min(1),
  DATABASE_URL_DIRECT: z.string().min(1).optional(),
  DIRECT_DATABASE_URL: z.string().min(1).optional(),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  ALLOW_DEGRADED_REDIS: BooleanFlagSchema.default(false),
  STICKY_SESSIONS: BooleanFlagSchema.default(false),
  WS_TRANSPORTS: z.string().optional(),
  MAINTENANCE_MODE: BooleanFlagSchema.default(false),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  GUEST_SESSION_SECRET: z.string().min(32, 'GUEST_SESSION_SECRET must be at least 32 characters'),
  QR_KEY_ENCRYPTION_KEY: z.string().min(32, 'QR_KEY_ENCRYPTION_KEY must be a base64 32-byte key'),
  DATA_ENCRYPTION_KEY: z.string().min(32, 'DATA_ENCRYPTION_KEY must be a base64 32-byte key'),

  S3_ENDPOINT: z.url().default('http://localhost:9000'),
  S3_BUCKET: z.string().min(1).default('tableflow-media'),
  S3_ACCESS_KEY: z.string().min(1).default('minioadmin'),
  S3_SECRET_KEY: z.string().min(1).default('minioadmin'),
  S3_PUBLIC_BASE_URL: z.url().default('http://localhost:9000/tableflow-media'),

  PAYMENT_PROVIDER_DEFAULT: z.enum(['mock', 'stripe', 'razorpay']).default('mock'),
  PAYMENTS_LIVE_ACK: z.string().optional(),
  GAME_FORFEIT_MS: z.coerce.number().int().min(200).max(300_000).default(30_000),
  GAME_FORFEIT_MIN_MOVES: z.coerce.number().int().min(0).max(50).default(2),
  GAME_FORFEIT_PAIR_COOLDOWN_S: z.coerce.number().int().min(0).max(604_800).default(3_600),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),

  EMAIL_PROVIDER: z.enum(['mailpit', 'resend', 'postmark']).default('mailpit'),
  EMAIL_FROM: z.string().min(3).default('TableFlow <no-reply@example.com>'),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
  RESEND_API_KEY: z.string().optional(),

  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),

  SENTRY_DSN: z.string().optional(),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
  BACKUP_R2_PREFIX: z.string().min(1).default('pg-backups'),
  PWNED_PASSWORD_CHECK: BooleanFlagSchema.default(false),
});

function validateProductionEnv(
  data: {
    readonly NODE_ENV: string;
    readonly DATABASE_URL_DIRECT?: string | undefined;
    readonly DIRECT_DATABASE_URL?: string | undefined;
    readonly COOKIE_DOMAIN?: string | undefined;
    readonly STRIPE_SECRET_KEY?: string | undefined;
    readonly RAZORPAY_KEY_ID?: string | undefined;
    readonly PAYMENTS_LIVE_ACK?: string | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (data.COOKIE_DOMAIN !== undefined && /[:/]/.test(data.COOKIE_DOMAIN)) {
    ctx.addIssue({
      code: 'custom',
      path: ['COOKIE_DOMAIN'],
      message: 'COOKIE_DOMAIN must be a hostname or leading-dot domain (no scheme or path)',
    });
  }
  if (data.NODE_ENV !== 'production') {
    return;
  }
  const directUrl = data.DATABASE_URL_DIRECT ?? data.DIRECT_DATABASE_URL;
  if (directUrl === undefined || directUrl.trim().length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_URL_DIRECT'],
      message:
        'DATABASE_URL_DIRECT (or DIRECT_DATABASE_URL) is required in production for non-pooled migrations and LISTEN/NOTIFY',
    });
  }
  const hasLiveKeys =
    (data.STRIPE_SECRET_KEY?.startsWith('sk_live_') ?? false) ||
    (data.RAZORPAY_KEY_ID?.startsWith('rzp_live_') ?? false);
  if (hasLiveKeys && data.PAYMENTS_LIVE_ACK !== 'I_HAVE_RUN_A_TEST_PAYMENT') {
    ctx.addIssue({
      code: 'custom',
      path: ['PAYMENTS_LIVE_ACK'],
      message:
        'Refusing to boot in production with live payment keys unless PAYMENTS_LIVE_ACK=I_HAVE_RUN_A_TEST_PAYMENT is set',
    });
  }
}

export const ApiEnvSchema = ApiEnvBaseSchema.superRefine(validateProductionEnv);

export const WorkerEnvSchema = ApiEnvBaseSchema.pick({
  NODE_ENV: true,
  DEPLOY_ENV: true,
  LOG_LEVEL: true,
  GUEST_PUBLIC_URL: true,
  DATABASE_URL: true,
  DATABASE_URL_DIRECT: true,
  DIRECT_DATABASE_URL: true,
  REDIS_URL: true,
  ALLOW_DEGRADED_REDIS: true,
  DATA_ENCRYPTION_KEY: true,
  EMAIL_PROVIDER: true,
  EMAIL_FROM: true,
  SMTP_HOST: true,
  SMTP_PORT: true,
  RESEND_API_KEY: true,
  PAYMENT_PROVIDER_DEFAULT: true,
  PAYMENTS_LIVE_ACK: true,
  STRIPE_SECRET_KEY: true,
  RAZORPAY_KEY_ID: true,
  RAZORPAY_KEY_SECRET: true,
  S3_ENDPOINT: true,
  S3_BUCKET: true,
  S3_ACCESS_KEY: true,
  S3_SECRET_KEY: true,
  BACKUP_R2_PREFIX: true,
  SENTRY_DSN: true,
  OTEL_EXPORTER_OTLP_ENDPOINT: true,
})
  .extend({
    GUEST_SESSION_SECRET: z.string().min(16).optional(),
  })
  .superRefine(validateProductionEnv);

export function resolveDirectDatabaseUrl(env: {
  readonly DATABASE_URL: string;
  readonly DATABASE_URL_DIRECT?: string | undefined;
  readonly DIRECT_DATABASE_URL?: string | undefined;
}): string {
  return env.DATABASE_URL_DIRECT ?? env.DIRECT_DATABASE_URL ?? env.DATABASE_URL;
}

export function resolveWsTransports(env: {
  readonly NODE_ENV: string;
  readonly STICKY_SESSIONS?: boolean | undefined;
  readonly WS_TRANSPORTS?: string | undefined;
}): Array<'websocket' | 'polling'> {
  if (env.WS_TRANSPORTS !== undefined && env.WS_TRANSPORTS.trim().length > 0) {
    const parsed = env.WS_TRANSPORTS.split(',')
      .map((part) => part.trim().toLowerCase())
      .filter((part): part is 'websocket' | 'polling' => part === 'websocket' || part === 'polling');
    if (parsed.length > 0) {
      if (env.NODE_ENV === 'production' && env.STICKY_SESSIONS !== true) {
        return ['websocket'];
      }
      return parsed;
    }
  }
  if (env.NODE_ENV === 'production') {
    return env.STICKY_SESSIONS === true ? ['polling', 'websocket'] : ['websocket'];
  }
  return ['websocket', 'polling'];
}

export function resolveTrustProxy(
  raw: string,
): boolean | string | string[] | ((address: string, hop: number) => boolean) {
  const trimmed = raw.trim();
  if (trimmed === 'true') {
    return true;
  }
  if (trimmed === 'false') {
    return false;
  }
  if (/^\d+$/.test(trimmed)) {
    const maxHops = Number.parseInt(trimmed, 10);
    return (_address: string, hop: number) => hop <= maxHops;
  }
  if (trimmed === 'loopback') {
    return ['127.0.0.1', '::1'];
  }
  return trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export type BaseEnv = z.infer<typeof BaseEnvSchema>;
export type ApiEnv = z.infer<typeof ApiEnvSchema>;
export type WorkerEnv = z.infer<typeof WorkerEnvSchema>;

export function parseEnv<TOutput>(
  schema: z.ZodType<TOutput>,
  rawEnv: Record<string, string | undefined>,
): TOutput {
  const result = schema.safeParse(rawEnv);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${formatted}`);
  }
  return result.data;
}
