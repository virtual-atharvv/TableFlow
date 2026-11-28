import 'dotenv/config';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import { parseEnv, WorkerEnvSchema, type WorkerEnv } from '@tableflow/shared';
import { createPgPool } from '@tableflow/db';
import { createEmailProvider } from '@tableflow/email';
import { processQueuedReceipts } from './receipts.js';

export * from './receipts.js';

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
  const connection = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: null,
    enableOfflineQueue: false,
    retryStrategy: () => null,
    connectTimeout: 1000,
  });

  try {
    await connection.connect();
    await connection.ping();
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

  const workers = WORKER_QUEUES.map(
    (queueName) =>
      new Worker(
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
          logger.info({ queue: queueName, jobId: job.id }, 'Processed worker job');
          return { processed: true };
        },
        { connection },
      ),
  );

  return {
    mode: 'bullmq',
    async close() {
      await Promise.all(workers.map((w) => w.close()));
      await connection.quit().catch(() => {
        connection.disconnect();
      });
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
