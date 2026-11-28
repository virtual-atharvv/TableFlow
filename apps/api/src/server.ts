import 'dotenv/config';
import { ApiEnvSchema, parseEnv } from '@tableflow/shared';
import { buildApp } from './app.js';

async function start(): Promise<void> {
  const env = parseEnv(ApiEnvSchema, process.env);
  const built = await buildApp({ env });

  await built.fastify.listen({
    port: env.API_PORT,
    host: env.API_HOST,
  });

  const shutdown = async () => {
    await built.close();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });
}

start().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
