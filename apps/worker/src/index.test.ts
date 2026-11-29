import { describe, expect, it } from 'vitest';
import { parseEnv, WorkerEnvSchema } from '@tableflow/shared';
import { startWorker, WORKER_QUEUES } from './index.js';

describe('worker queues & lifecycle', () => {
  it('registers all required domain job queues', () => {
    expect(WORKER_QUEUES).toEqual(['email', 'reconcile', 'expiry', 'reports', 'rewards']);
  });

  it('enters degraded mode cleanly when ALLOW_DEGRADED_REDIS=true and throws when false against unreachable port', async () => {
    const degradedEnv = parseEnv(WorkerEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@127.0.0.1:5432/tableflow',
      REDIS_URL: 'redis://127.0.0.1:59999',
      ALLOW_DEGRADED_REDIS: 'true',
      LOG_LEVEL: 'silent',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });
    const rt = await startWorker(degradedEnv);
    expect(rt.mode).toBe('degraded');
    await rt.close();

    const strictEnv = parseEnv(WorkerEnvSchema, {
      ...degradedEnv,
      ALLOW_DEGRADED_REDIS: 'false',
    });
    await expect(startWorker(strictEnv)).rejects.toThrow();
  });

  it('connects in bullmq mode against real Redis when ALLOW_DEGRADED_REDIS=false', async () => {
    if (!process.env.REDIS_URL) {
      return;
    }
    const env = parseEnv(WorkerEnvSchema, {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@127.0.0.1:5432/tableflow',
      REDIS_URL: process.env.REDIS_URL,
      ALLOW_DEGRADED_REDIS: 'false',
      LOG_LEVEL: 'silent',
      DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    });
    const rt = await startWorker(env);
    expect(rt.mode).toBe('bullmq');
    await rt.close();
  });
});
