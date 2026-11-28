import 'dotenv/config';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import { parseEnv, WorkerEnvSchema, type WorkerEnv } from '@tableflow/shared';

export const WORKER_QUEUES = ['email', 'reconcile', 'expiry', 'reports', 'rewards'] as const;
export type WorkerQueueName = (typeof WORKER_QUEUES)[number];

export interface WorkerRuntime {
  readonly mode: 'bullmq' | 'degraded';
  close(): Promise<void>;
}

export async function startWorker(env: WorkerEnv): Promise<WorkerRuntime> {
  const logger = pino({ level: env.LOG_LEVEL, base: { service: 'tableflow-worker' } });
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
          return undefined;
        },
      };
    }
    throw err;
  }

  const workers = WORKER_QUEUES.map(
    (queueName) =>
      new Worker(
        queueName,
        async (job) => {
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
