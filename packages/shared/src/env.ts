import { z } from 'zod';

const BooleanFlagSchema = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');

export const BaseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_BASE_DOMAIN: z.string().min(1).default('localhost'),
  API_PUBLIC_URL: z.string().url().default('http://localhost:4000'),
  GUEST_PUBLIC_URL: z.string().url().default('http://localhost:3000'),
  CONSOLE_PUBLIC_URL: z.string().url().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export const ApiEnvSchema = BaseEnvSchema.extend({
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  API_HOST: z.string().min(1).default('0.0.0.0'),
  DATABASE_URL: z.string().min(1),
  DIRECT_DATABASE_URL: z.string().min(1).optional(),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  ALLOW_DEGRADED_REDIS: BooleanFlagSchema.default(false),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  GUEST_SESSION_SECRET: z.string().min(32, 'GUEST_SESSION_SECRET must be at least 32 characters'),
  QR_KEY_ENCRYPTION_KEY: z.string().min(32, 'QR_KEY_ENCRYPTION_KEY must be a base64 32-byte key'),
  DATA_ENCRYPTION_KEY: z.string().min(32, 'DATA_ENCRYPTION_KEY must be a base64 32-byte key'),

  S3_ENDPOINT: z.string().url().default('http://localhost:9000'),
  S3_BUCKET: z.string().min(1).default('tableflow-media'),
  S3_ACCESS_KEY: z.string().min(1).default('minioadmin'),
  S3_SECRET_KEY: z.string().min(1).default('minioadmin'),
  S3_PUBLIC_BASE_URL: z.string().url().default('http://localhost:9000/tableflow-media'),

  PAYMENT_PROVIDER_DEFAULT: z.enum(['mock', 'stripe', 'razorpay']).default('mock'),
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
});

export const WorkerEnvSchema = ApiEnvSchema.pick({
  NODE_ENV: true,
  LOG_LEVEL: true,
  GUEST_PUBLIC_URL: true,
  DATABASE_URL: true,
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
  STRIPE_SECRET_KEY: true,
  RAZORPAY_KEY_ID: true,
  RAZORPAY_KEY_SECRET: true,
  S3_ENDPOINT: true,
  S3_BUCKET: true,
  S3_ACCESS_KEY: true,
  S3_SECRET_KEY: true,
}).extend({
  GUEST_SESSION_SECRET: z.string().min(16).optional(),
});

export type BaseEnv = z.infer<typeof BaseEnvSchema>;
export type ApiEnv = z.infer<typeof ApiEnvSchema>;
export type WorkerEnv = z.infer<typeof WorkerEnvSchema>;

export function parseEnv<TOutput>(
  schema: z.ZodType<TOutput, z.ZodTypeDef, unknown>,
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
