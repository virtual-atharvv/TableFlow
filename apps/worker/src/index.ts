import 'dotenv/config';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import { parseEnv, reportSentryException, WorkerEnvSchema, type WorkerEnv } from '@tableflow/shared';
import { createPgPool } from '@tableflow/db';
import { createEmailProvider } from '@tableflow/email';
import { createPaymentProviderRegistry } from '@tableflow/payments';
import { processQueuedReceipts } from './receipts.js';
import { reconcilePendingPaymentsWorker } from './reconcile.js';
import { sendDailySummaryReports } from './reports.js';
import { runRetentionSweep } from './retention.js';

export * from './receipts.js';
export * from './reconcile.js';
export * from './reports.js';
export * from './retention.js';

export const WORKER_QUEUES = ['email', 'reconcile', 'expiry', 'reports', 'rewards'] as const;
export type WorkerQueueName = (typeof WORKER_QUEUES)[number];

export interface WorkerRuntime {
  readonly mode: 'bullmq' | 'degraded';
  close(): Promise<void>;
}

export async function startWorker(env: WorkerEnv): Promise<WorkerRuntime> {
  const logger = pino({ level: env.LOG_LEVEL, base: { service: 'tableflow-worker' } });
  const pool = createPgPool(env.DATABASE_URL);
  const emailProvider = createEmailProvider({
    provider: env.EMAIL_PROVIDER,
    from: env.EMAIL_FROM,
    smtpHost: env.SMTP_HOST,
    smtpPort: env.SMTP_PORT,
    resendApiKey: env.RESEND_API_KEY,
  });
  const paymentRegistry = createPaymentProviderRegistry({
    defaultProvider: env.PAYMENT_PROVIDER_DEFAULT,
    stripeSecretKey: env.STRIPE_SECRET_KEY,
    razorpayKeyId: env.RAZORPAY_KEY_ID,
    razorpayKeySecret: env.RAZORPAY_KEY_SECRET,
  });
  const parsedRedis = new URL(env.REDIS_URL);
  const connection = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: null,
    enableOfflineQueue: false,
    retryStrategy: () => null,
    connectTimeout: 1000,
  });
  connection.on('error', () => undefined);

  try {
    await connection.connect();
    await connection.ping();
    await connection.quit().catch(() => {
      connection.disconnect();
    });
  } catch (err) {
    await connection.quit().catch(() => {
      connection.disconnect();
    });
    if (env.ALLOW_DEGRADED_REDIS) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Redis unavailable; worker idling in degraded mode',
      );
      return {
        mode: 'degraded',
        async close() {
          await pool.end();
        },
      };
    }
    await pool.end();
    throw err;
  }

  const bullConnection = {
    host: parsedRedis.hostname,
    port: parsedRedis.port.length > 0 ? Number(parsedRedis.port) : 6379,
    ...(parsedRedis.username.length > 0 ? { username: decodeURIComponent(parsedRedis.username) } : {}),
    ...(parsedRedis.password.length > 0 ? { password: decodeURIComponent(parsedRedis.password) } : {}),
    maxRetriesPerRequest: null,
  };

  const workers = WORKER_QUEUES.map((queueName) => {
    const worker = new Worker(
      queueName,
      async (job) => {
        if (queueName === 'email') {
          const stats = await processQueuedReceipts(pool, {
            dataEncryptionKey: env.DATA_ENCRYPTION_KEY,
            tokenSecret: env.GUEST_SESSION_SECRET ?? env.DATA_ENCRYPTION_KEY,
            guestPublicUrl: env.GUEST_PUBLIC_URL,
            emailProvider,
          });
          logger.info({ queue: queueName, jobId: job.id, stats }, 'Processed receipt email batch');
          return stats;
        }
        if (queueName === 'expiry') {
          const stats = await runRetentionSweep(pool);
          logger.info({ queue: queueName, jobId: job.id, stats }, 'Processed expiry and GDPR retention sweep');
          return stats;
        }
        if (queueName === 'reconcile') {
          const stats = await reconcilePendingPaymentsWorker(pool, paymentRegistry);
          logger.info({ queue: queueName, jobId: job.id, stats }, 'Processed pending payment reconciliation sweep');
          return stats;
        }
        if (queueName === 'reports') {
          const stats = await sendDailySummaryReports(pool, { emailProvider });
          logger.info({ queue: queueName, jobId: job.id, stats }, 'Processed scheduled daily summary reports');
          return stats;
        }
        logger.info({ queue: queueName, jobId: job.id }, 'Processed worker job');
        return { processed: true };
      },
      { connection: bullConnection },
    );
    worker.on('failed', (job, error) => {
      void reportSentryException({
        dsn: env.SENTRY_DSN,
        environment: env.DEPLOY_ENV ?? env.NODE_ENV,
        service: 'tableflow-worker',
        error,
        route: `queue:${queueName}`,
        correlationId: job?.id,
      });
    });
    return worker;
  });
  await Promise.all(workers.map((w) => w.waitUntilReady()));

  return {
    mode: 'bullmq',
    async close() {
      await Promise.all(workers.map((w) => w.close()));
      await pool.end();
    },
  };
}

if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  const env = parseEnv(WorkerEnvSchema, process.env);
  startWorker(env)
    .then((runtime) => {
      const shutdown = async () => {
        await runtime.close();
        process.exit(0);
      };
      process.on('SIGINT', () => void shutdown());
      process.on('SIGTERM', () => void shutdown());
    })
    .catch((err: unknown) => {
      console.error(err);
      process.exit(1);
    });
}
